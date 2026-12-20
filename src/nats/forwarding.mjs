import { randomBytes } from 'node:crypto';
import { decideRequest, refusedDecision } from '../forwarder/decisions.mjs';
import { forwarderRecord, hasLiveForwarder, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';
import { runForwarding } from '../forwarder/run.mjs';
import { readGrants } from '../local/grants-folder.mjs';
import { requesters } from '../grants.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { connectWith } from './connect.mjs';
import { reconnecting } from './reconnecting.mjs';
import { mintUser } from './credential.mjs';
import { refuseToServeAnotherForm } from './form.mjs';
import { BUCKETS, REQUEST_NAME_HEADER, REQUESTS, SLOTS } from './layout.mjs';
import { forwarderPermissions } from './permissions.mjs';
import { isOfTheBoard } from './failures.mjs';
import { append, readOr, recordFor } from './record.mjs';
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
 * network dropped closes it, is made again at the next pass or renewal, so it does not stop a
 * watching forwarder, which says why it cannot reach the server (`runForwarding`). A credential the
 * server refuses stops it, with that refusal. A board that does not name this build's form, as one
 * another build made, or one whose provisioning was cut short, is refused before it serves. Once it
 * serves, nothing the board holds ends it or holds up another member's request: what it cannot read is
 * said (`sayingOnce`), and refuses at most the request whose decision needs it. It removes its record
 * when it stops.
 *
 * @param {{ server: string, issuer: string, ca?: string }} config
 * @param {{ grants: string, input: string, watch?: number, emit: (value: unknown) => void,
 *   signal?: AbortSignal, timing: import('../timing.mjs').Timing }} options `emit` is also given each
 *   thing the forwarder could not read or failed at, once (`sayingOnce`); `timing` gives the clock and
 *   the length of the forwarder's lease; with `watch`, a pass every `watch`
 *   milliseconds until `signal` aborts, each pass that did something emitted as a line; without, one pass
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number } } | { stopped: string }>}
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live;
 *   `bad-credential` for a signing key that is not an account's; `no-board` for a server that
 *   cannot be reached; `bad-record` for a board another build made or whose provisioning did not finish
 */
export async function runNatsForwarder(config, { grants, input, watch, emit, signal, timing }) {
  const { clock, leases } = timing;
  const { credential } = await mintUser({ account: config.issuer, signingSeed: input.trim(), name: 'forwarder', permissions: forwarderPermissions() });
  const holder = randomBytes(8).toString('hex');
  const connection = reconnecting(() => connectWith(config, credential, timing), config.server);
  const issued = issuedMembers();
  const unread = sayingOnce(emit);
  const putRecord = () => connection.whileOpen(async (client) => {
    const records = await client.bucket(BUCKETS.forwarders);
    await records.put(holder, serialiseForwarderRecord(forwarderRecord(holder, clock.now(), leases.forwarder)));
  });
  const isAnotherRunning = () => connection.whileOpen((client) => hasForwarder(client, clock.now()));
  return runForwarding({
    where: config.server,
    take: async () => {
      await connection.whileOpen((client) => refuseToServeAnotherForm(client.jsm, config.server));
      if (await isAnotherRunning()) throw new BoardRefusal('forwarder-running', 'a forwarder already runs for this board; its record in the forwarders bucket is live');
      await putRecord();
    },
    open: async () => {},
    pass: (progressed, stopped) => connection.whileOpen((client) => forwardOnce(client, { grantsFolder: grants, issued, unread, progressed, stopped }, clock)),
    renew: putRecord,
    outlives: isConnectionLost,
    release: async () => {
      await connection.whileOpen(async (client) => (await client.bucket(BUCKETS.forwarders)).delete(holder)).catch(() => {});
    },
    close: () => connection.close(),
  }, { watch, emit, signal, timing });
}

/** Whether a pass's or a renewal's failure says the server could not be reached or the connection went. */
function isConnectionLost(error) {
  return error instanceof BoardRefusal && error.code === 'no-board';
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
async function forwardOnce(client, { grantsFolder, issued, unread, progressed, stopped }, clock) {
  const grants = await readGrants(grantsFolder);
  return { ...(await decidedUnder(client, { grants, issued, unread, progressed, stopped, now: timeText(clock.now()) })), faults: grants.faults };
}

/**
 * Decides, one request at a time, the requests of each member `grants` and `issued` name, and
 * calls `progressed` after each is decided and its outcome held, so a pass of many requests reports
 * its work as it goes and one that stops partway reports only what it finished. Where what it throws
 * is the run's own stop (`stopped(error)`), it ends there, with what it decided and `stopped`. It
 * throws on what the server or the connection raised, and what `progressed` throws. A fault met in the
 * work of one member's requests is said and holds up no other's (`pastFaults`): a request it was
 * met in is refused, so its member is told at once rather than left waiting on a forwarder that runs.
 *
 * @param {object} client a forwarder's client
 * @param {{ grants: object, issued: { since: (client: object, unread: Function) => Promise<object[]> }, unread: (at: string, error: unknown) => void, progressed: () => Promise<void>, stopped: (error: unknown) => boolean, now: string }} pass
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number }, stopped?: true }>}
 */
export async function decidedUnder(client, { grants, issued, unread, progressed, stopped, now }) {
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  try {
    for (const owner of membersToDecide(requesters(grants), await issued.since(client, unread))) {
      const requests = await pastFaults(() => requestsOf(client, owner), { at: `the requests of ${owner}`, unread, otherwise: async () => [] });
      for (const request of requests) {
        const at = `a request of ${owner}`;
        const refused = () => pastFaults(() => refuseForAFault(client, request, owner), { at, unread, otherwise: async () => undefined });
        const outcome = await pastFaults(() => decideAndRemove(client, request, { owner, grants, now, unread }), { at, unread, otherwise: refused });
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

/**
 * Does `work`, and where it meets a fault that is neither the server's nor the connection's, says it
 * and does `otherwise` instead.
 *
 * @template T
 * @param {() => Promise<T>} work
 * @param {{ at: string, unread: (at: string, error: unknown) => void, otherwise: () => Promise<T> }} met
 * @returns {Promise<T>}
 */
async function pastFaults(work, { at, unread, otherwise }) {
  try {
    return await work();
  } catch (error) {
    if (isOfTheBoard(error)) throw error;
    unread(at, error);
    return otherwise();
  }
}

/**
 * Says what a forwarder could not read or failed at on its output, each once however often it is met.
 * What tells the two apart is what was thrown: the board's readers refuse what is not in its form, as
 * a `BoardRefusal`, so that is a record that cannot be read, `{ unreadable: { record, why } }`, in the
 * reader's words. Anything else is a fault of the forwarder's own code, whatever it was reading,
 * `{ failed: { at, why } }`, with where in the code it arose.
 *
 * @param {(value: unknown) => void} emit
 * @returns {(at: string, error: unknown) => void}
 */
export function sayingOnce(emit) {
  const said = new Set();
  return (at, error) => {
    const line = error instanceof BoardRefusal ? { unreadable: { record: at, why: error.message } } : { failed: { at, why: error?.stack ?? String(error) } };
    const text = JSON.stringify(line);
    if (said.has(text)) return;
    said.add(text);
    emit(line);
  };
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
 * slots, and any request it wrote before the revocation is refused once and removed. A key that names
 * no member names nobody whose requests could be decided, so it is said to `unread` and passed over.
 *
 * @returns {{ since: (client: object, unread: (at: string, error: unknown) => void) => Promise<import('../member-id.mjs').MemberId[]> }}
 */
function issuedMembers() {
  const members = new Map();
  let next = 1;
  return {
    since: async (client, unread) => {
      for (;;) {
        const entry = await client.first(`KV_${BUCKETS.issued}`, `$KV.${BUCKETS.issued}.>`, next);
        if (entry === null) break;
        next = entry.seq + 1;
        const { value: member } = readOr(entry.subject, () => SUBJECTS.issuedMember(entry.subject.slice(`$KV.${BUCKETS.issued}.`.length)), unread);
        if (member !== undefined) members.set(member.toString(), member);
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
async function decideAndRemove(client, request, { owner, grants, now, unread }) {
  const entry = { owner, name: nameOf(request), text: request.string() };
  const record = await recordFor(client, entry, unread);
  return appendAndRemove(client, request, { record, decision: decideRequest({ record, grants, entry, origin: CREDENTIAL, now }) });
}

/** Refuses a request the forwarder met a fault of its own in deciding, so its member is told, and is told it is no fault of the request's. */
async function refuseForAFault(client, request, owner) {
  const refusal = new BoardRefusal('board-failed', "the board's forwarder failed in deciding this request, a fault of the forwarder's that its output says; a new request, such as a post under another id, is decided afresh");
  return appendAndRemove(client, request, { decision: refusedDecision({ owner, name: nameOf(request) }, refusal) });
}

async function appendAndRemove(client, request, { record, decision }) {
  if (!(await append(client, record, decision))) return undefined;
  await client.jsm.streams.deleteMessage(REQUESTS, request.seq, false).catch(() => {});
  return decision.outcome;
}

const nameOf = (request) => request.header?.get(REQUEST_NAME_HEADER) || '';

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

