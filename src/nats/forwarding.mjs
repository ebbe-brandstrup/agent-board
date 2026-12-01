import { randomBytes } from 'node:crypto';
import { TimeoutError } from '@nats-io/nats-core';
import { decideRequest } from '../forwarder/decisions.mjs';
import { forwarderRecord, hasLiveForwarder, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';
import { runForwarding } from '../forwarder/run.mjs';
import { readGrants } from '../local/grants-folder.mjs';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { asRefusal, connectWith } from './board-client.mjs';
import { mintUser } from './credential.mjs';
import { BUCKETS, REQUEST_NAME_HEADER, REQUESTS, SLOTS } from './layout.mjs';
import { forwarderPermissions } from './permissions.mjs';
import { append, recordFor } from './record.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * Runs the NATS board's forwarder, the only writer of the board's record, with the rule and the run
 * every board's forwarder has (`decideRequest`, `runForwarding`), its record in the `forwarders` bucket.
 *
 * It reads the account's signing key on standard input and mints itself a user of its own with the
 * forwarder's permissions, so it holds no credential anywhere else. Each pass reads the grants tables in the
 * folder `grants`, and decides, for each member they define, the requests in that member's slots,
 * one at a time: each is decided against what the record holds about it, read just before, and its
 * outcome appended; a request is removed once the record holds its outcome. Records are written once
 * at the subjects their identities give them, so a forwarder stopped at any point and started again,
 * or two forwarders running at once, record each decision once. A pass or a renewal the server does
 * not answer in time is made again at the next, and a connection that closes, as a server restarted
 * or a network dropped closes it, is made again at the next pass or renewal, so neither stops the
 * forwarder. It removes its record when it stops.
 *
 * @param {{ server: string, issuer: string, ca?: string }} config
 * @param {{ grants: string, input: string, watch?: number, emit: (value: unknown) => void,
 *   signal?: AbortSignal, clock?: () => number }} options with `watch`, a pass every `watch`
 *   milliseconds until `signal` aborts, each pass that did something emitted as a line; without, one pass
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number } } | { stopped: string }>}
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live;
 *   `bad-credential` for a signing key that is not an account's; `no-board` for a server that
 *   cannot be reached
 */
export async function runNatsForwarder(config, { grants, input, watch, emit, signal, clock = Date.now }) {
  const { credential } = await mintUser({ account: config.issuer, signingSeed: input.trim(), name: 'forwarder', permissions: forwarderPermissions() });
  const holder = randomBytes(8).toString('hex');
  const connection = reconnecting(() => connectWith(config, credential));
  const putRecord = async () => (await (await connection.open()).bucket(BUCKETS.forwarders)).put(holder, serialiseForwarderRecord(forwarderRecord(holder, clock(), watch)));
  return runForwarding({
    where: config.server,
    take: async () => {
      if (await hasForwarder(await connection.open(), clock())) throw new BoardRefusal('forwarder-running', 'a forwarder already runs for this board; its record in the forwarders bucket is live');
      await putRecord();
    },
    open: async () => {},
    pass: () => connection.whileOpen((client) => forwardOnce(client, grants, clock), { pass: { recorded: 0, acknowledged: 0, refused: 0 } }),
    renew: putRecord,
    outlives: (error) => isUnansweredInTime(error) || isConnectionLost(error),
    release: async () => {
      await connection.whileOpen(async (client) => (await client.bucket(BUCKETS.forwarders)).delete(holder), undefined).catch(() => {});
    },
    close: () => connection.close(),
  }, { watch, emit, signal });
}

/**
 * A connection made again whenever the one before has closed, so a server restarted, or a network
 * that dropped, costs the passes in between and not the forwarder. `whileOpen(work, lost)` runs
 * `work` on the connection and resolves to `lost` where the connection closes, or cannot be made,
 * first; `close()` closes the connection it holds.
 */
export function reconnecting(connect) {
  let current;
  const open = async () => {
    if (current === undefined || current.isClosed()) current = await connect();
    return current;
  };
  return {
    open,
    close: async () => {
      await current?.close();
    },
    whileOpen: async (work, lost) => {
      try {
        const client = await open();
        return await client.whileOpen(work(client));
      } catch (error) {
        if (!isConnectionLost(error)) throw error;
        return lost;
      }
    },
  };
}

/** Whether `error` says the server could not be reached or the connection went, as a refusal or as the client's own error. */
function isConnectionLost(error) {
  return asRefusal(error)?.code === 'no-board';
}

/**
 * Whether the board has a forwarder: any forwarder's record in the bucket is live, by `now`.
 *
 * @param {object} client a client allowed to read the `forwarders` bucket
 * @param {number} now milliseconds since the epoch
 * @returns {Promise<boolean>}
 */
export async function hasForwarder(client, now) {
  return hasLiveForwarder(await forwarderRecords(client), now);
}

async function forwarderRecords(client) {
  const found = [];
  for await (const message of await client.jsm.direct.getLastMessagesFor(`KV_${BUCKETS.forwarders}`, { multi_last: [`$KV.${BUCKETS.forwarders}.*`] })) {
    if (message.data.length === 0) continue;
    try {
      found.push(parseForwarderRecord(message.string()));
    } catch (error) {
      if (!(error instanceof BoardRefusal)) throw error;
    }
  }
  return found;
}

/**
 * One pass: decides every request in the slots of each member the grants define. A pass stops where
 * the server does not answer in time, keeping what it decided, and the next pass goes on from there;
 * each record is written once, so a decision cut short is made again whole.
 */
async function forwardOnce(client, grantsFolder, clock) {
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  const grants = await grantsOrRefusal(grantsFolder);
  const now = new Date(clock()).toISOString();
  try {
    for (const owner of grants instanceof BoardRefusal ? [] : [...grants.keys()].map((id) => MemberId.parse(id))) {
      for (const request of await requestsOf(client, owner)) {
        const outcome = await decideAndRemove(client, request, { owner, grants, now });
        if (Object.hasOwn(pass, outcome)) pass[outcome] += 1;
      }
    }
  } catch (error) {
    if (!isUnansweredInTime(error)) throw error;
  }
  return { pass };
}

/** Decides one request, appends its outcome, and removes the request once the record holds it; resolves to the outcome appended, if any. */
async function decideAndRemove(client, request, { owner, grants, now }) {
  const entry = { owner, name: request.header?.get(REQUEST_NAME_HEADER) || '', text: request.string() };
  const record = await recordFor(client, entry);
  const decision = decideRequest({ record, grants, entry, now });
  if (!(await append(client, record, decision))) return undefined;
  await client.jsm.streams.deleteMessage(REQUESTS, request.seq, false).catch(() => {});
  return decision.outcome;
}

function isUnansweredInTime(error) {
  return error instanceof TimeoutError || error?.cause instanceof TimeoutError;
}

/** The requests in a member's slots, oldest first. */
async function requestsOf(client, owner) {
  const requests = [];
  let seq = 1;
  while (requests.length < SLOTS) {
    const next = await client.first(REQUESTS, SUBJECTS.requestsOf(owner), seq);
    if (next === null) break;
    requests.push(next);
    seq = next.seq + 1;
  }
  return requests;
}

async function grantsOrRefusal(folder) {
  try {
    return await readGrants(folder);
  } catch (error) {
    if (error instanceof BoardRefusal) return error;
    throw error;
  }
}
