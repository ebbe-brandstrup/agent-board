import { randomBytes } from 'node:crypto';
import { decideRequest } from '../forwarder/decisions.mjs';
import { forwarderRecord, hasLiveForwarder, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';
import { runForwarding } from '../forwarder/run.mjs';
import { readGrants } from '../local/grants-folder.mjs';
import { requesters } from '../grants.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { asRefusal, connectWith, reconnecting } from './board-client.mjs';
import { mintUser } from './credential.mjs';
import { BUCKETS, REQUEST_NAME_HEADER, REQUESTS, SLOTS } from './layout.mjs';
import { forwarderPermissions } from './permissions.mjs';
import { append, recordFor } from './record.mjs';
import { timeText } from '../time-forms.mjs';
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
 * or two forwarders running at once, record each decision once. Its record is renewed as its work
 * progresses, after each request it decides (`runForwarding`). A request the server does not answer
 * in time is asked again while the connection is open, so a slow server holds the forwarder, whose
 * record then lapses, and refuses it nothing; a connection that closes, as a server restarted or a
 * network dropped closes it, is made again at the next pass or renewal, so it does not stop the
 * forwarder. It removes its record when it stops.
 *
 * @param {{ server: string, issuer: string, ca?: string }} config
 * @param {{ grants: string, input: string, watch?: number, emit: (value: unknown) => void,
 *   signal?: AbortSignal, timing: import('../timing.mjs').Timing }} options `timing` gives the clock and
 *   the length of the forwarder's lease; with `watch`, a pass every `watch`
 *   milliseconds until `signal` aborts, each pass that did something emitted as a line; without, one pass
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number } } | { stopped: string }>}
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live;
 *   `bad-credential` for a signing key that is not an account's; `no-board` for a server that
 *   cannot be reached
 */
export async function runNatsForwarder(config, { grants, input, watch, emit, signal, timing }) {
  const { clock, leases } = timing;
  const { credential } = await mintUser({ account: config.issuer, signingSeed: input.trim(), name: 'forwarder', permissions: forwarderPermissions() });
  const holder = randomBytes(8).toString('hex');
  const connection = reconnecting(() => connectWith(config, credential, timing), config.server);
  const issued = issuedMembers();
  const putRecord = async () => (await (await connection.open()).bucket(BUCKETS.forwarders)).put(holder, serialiseForwarderRecord(forwarderRecord(holder, clock.now(), leases.forwarder)));
  return runForwarding({
    where: config.server,
    take: async () => {
      if (await hasForwarder(await connection.open(), clock.now())) throw new BoardRefusal('forwarder-running', 'a forwarder already runs for this board; its record in the forwarders bucket is live');
      await putRecord();
    },
    open: async () => {},
    pass: (progressed, stopped) => connection.whileOpen((client) => forwardOnce(client, { grantsFolder: grants, issued, progressed, stopped }, clock), { pass: { recorded: 0, acknowledged: 0, refused: 0 }, stoppedShort: true }),
    renew: putRecord,
    outlives: isConnectionLost,
    release: async () => {
      await connection.whileOpen(async (client) => (await client.bucket(BUCKETS.forwarders)).delete(holder), undefined).catch(() => {});
    },
    close: () => connection.close(),
  }, { watch, emit, signal, timing });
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
  for (const message of await client.lastMessages(`KV_${BUCKETS.forwarders}`, `$KV.${BUCKETS.forwarders}.*`)) {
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
 * One pass: decides every request in the slots of each member the grants define or a fault in them
 * left out (`requesters`), and of each member the installation issued a credential to, and says
 * what the grants left out. A member issued a credential and since dropped from the tables can still
 * write its slots while that credential lasts, so its requests are refused, as from a member the
 * grants do not define, rather than left to wait. A pass the connection's closing cuts short keeps
 * what it decided, and the next pass goes on from there; each record is written once, so a
 * decision cut short is made again whole.
 */
async function forwardOnce(client, { grantsFolder, issued, progressed, stopped }, clock) {
  const grants = await readGrants(grantsFolder);
  return { ...(await decidedUnder(client, { grants, issued, progressed, stopped, now: timeText(clock.now()) })), faults: grants.faults };
}

/**
 * Decides, one request at a time, the requests of each member `grants` and `issued` name, and
 * calls `progressed` after each is decided and its outcome held, so a pass of many requests reports
 * its work as it goes and one that stops partway reports only what it finished. Where what it throws
 * is the run's own stop (`stopped(error)`), it ends there, with what it decided and `stopped`; any
 * other error it throws on.
 *
 * @param {object} client a forwarder's client
 * @param {{ grants: object, issued: { since: (client: object) => Promise<object[]> }, progressed: () => Promise<void>, stopped: (error: unknown) => boolean, now: string }} pass
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number }, stopped?: true }>}
 */
export async function decidedUnder(client, { grants, issued, progressed, stopped, now }) {
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  try {
    for (const owner of membersToDecide(requesters(grants), await issued.since(client))) {
      for (const request of await requestsOf(client, owner)) {
        const outcome = await decideAndRemove(client, request, { owner, grants, now });
        if (Object.hasOwn(pass, outcome)) pass[outcome] += 1;
        await progressed();
      }
    }
  } catch (error) {
    if (!stopped(error)) throw error;
    return { pass, stopped: true };
  }
  return { pass };
}

function membersToDecide(fromGrants, fromIssued) {
  const named = new Set(fromGrants.map(String));
  return [...fromGrants, ...fromIssued.filter((member) => !named.has(member.toString()))];
}

/**
 * The members the installation has issued a credential to, read from the `issued` bucket as it
 * grows: each call reads only the keys written since the last, so a pass costs one request where
 * nothing was issued. A member stays once issued. Its credentials may have been revoked since, and
 * then the server refuses whatever it would write, so it costs each pass one look at its empty
 * slots, and any request it wrote before the revocation is refused once and removed.
 *
 * @returns {{ since: (client: object) => Promise<import('../member-id.mjs').MemberId[]> }}
 */
function issuedMembers() {
  const members = new Map();
  let next = 1;
  return {
    since: async (client) => {
      for (;;) {
        const entry = await client.first(`KV_${BUCKETS.issued}`, `$KV.${BUCKETS.issued}.>`, next);
        if (entry === null) break;
        next = entry.seq + 1;
        const member = SUBJECTS.issuedMember(entry.subject.slice(`$KV.${BUCKETS.issued}.`.length));
        members.set(member.toString(), member);
      }
      return [...members.values()];
    },
  };
}

/**
 * Where every request on this board comes from: the server lets only a member's own credential write
 * the slots named for it, so the slot a request is read from verifies its sender.
 */
const CREDENTIAL = Object.freeze({ verifiedBy: 'credential' });

/** Decides one request, appends its outcome, and removes the request once the record holds it; resolves to the outcome appended, if any. */
async function decideAndRemove(client, request, { owner, grants, now }) {
  const entry = { owner, name: request.header?.get(REQUEST_NAME_HEADER) || '', text: request.string() };
  const record = await recordFor(client, entry);
  const decision = decideRequest({ record, grants, entry, origin: CREDENTIAL, now });
  if (!(await append(client, record, decision))) return undefined;
  await client.jsm.streams.deleteMessage(REQUESTS, request.seq, false).catch(() => {});
  return decision.outcome;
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

