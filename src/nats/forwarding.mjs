import { threadsPublished } from './thread-entries.mjs';
import { randomBytes } from 'node:crypto';
import { decideRequest, faultedDecision } from '../forwarder/decisions.mjs';
import { forwarderRecord, hasLiveForwarder, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';
import { runForwarding } from '../forwarder/run.mjs';
import { readOr, sayingOnce } from '../forwarder/faults-said.mjs';
import { readGrants } from '../local/grants-folder.mjs';
import { requesters } from '../grants.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { NeverAnswered } from './asking-again.mjs';
import { connectWith } from './connect.mjs';
import { reconnecting } from './reconnecting.mjs';
import { mintUser } from './credential.mjs';
import { refuseToServeAnotherForm } from './form.mjs';
import { issuedMembers } from './issued-members.mjs';
import { listsGiven } from './member-lists.mjs';
import { publishedKeys } from './published-keys.mjs';
import { retirementsGiven } from './retirements.mjs';
import { BUCKETS, REQUEST_NAME_HEADER, REQUESTS } from './layout.mjs';
import { patienceOf } from './letting-go.mjs';
import { forwarderPermissions, postFiltersUnder } from './permissions.mjs';
import { isOfTheBoard } from './failures.mjs';
import { append, recordFor } from './record.mjs';
import { textOf } from './stored-messages.mjs';
import { timeText } from '../time-forms.mjs';
import { SUBJECTS } from './subjects.mjs';
import { returnedToSenders, settledRetirements } from '../forwarder/returning.mjs';
import { awaitedMessages, undeliverableDecided } from '../forwarder/undeliverable-pass.mjs';
import { natsReturnStore } from './returning.mjs';
import { natsUndeliverableStore } from './undeliverable.mjs';
import { THIS_HOST } from '../harness-process.mjs';
import { PASS_ASKS, forwardingPass, opening } from './pass-plan.mjs';
import { answeredWalk } from '../walk.mjs';
import { passInSteps, reportedSteps } from './pass-steps.mjs';

/**
 * The most messages of retired members a pass returns, where another pass follows it. Each costs its thread's
 * publishing too, one after another, and every member's requests wait for the pass's end. So this bounds how
 * long they wait on a long mailbox, and the passes that follow return the rest.
 */
const MOST_RETURNED = 20;

/**
 * Runs the NATS board's forwarder, the only writer of the board's record, with the rule and the run
 * every board's forwarder has (`decideRequest`, `runForwarding`), its record in the `forwarders` bucket. It says it
 * forwards once it has published whom each member may address (`listsPublished`).
 *
 * It reads the account's signing key on standard input and mints itself a user of its own with the
 * forwarder's permissions, so it holds no credential anywhere else. Each pass looks for the requests that
 * wait, then reads the grants tables in the folder `grants`, and decides those requests, oldest first, one at
 * a time: each is decided against what the record holds about it, read just before, and its outcome appended; a request is removed once the record holds its outcome. Before them each pass publishes, for
 * each member the tables define, whom it may address, and after them, for each the tables retire, its
 * successor, both where that changed (`publishedKeys`). Each pass then returns the unread messages of the
 * members retired since (`returnedToSenders`), at most `MOST_RETURNED` of them where more passes follow, and
 * writes the undeliverable fact of each message no session of its recipient was in reach to read for the
 * board's bound (`undeliverableDecided`). Records are written once
 * at the subjects their identities give them, so a forwarder stopped at any point and started again,
 * or two forwarders running at once, record each decision once. Its record is renewed as its work
 * progresses, after each request it decides (`runForwarding`). A request the server does not answer
 * in time is asked again for the connection lease, so a slow server holds the forwarder, whose
 * record then lapses; a read it leaves unanswered for that long refuses the one request whose decision
 * needs it, and `signal` ends any wait for an answer, or for a connection being made, at once; a
 * connection that closes, as a server restarted or a network dropped closes it, is made again at the next pass or renewal, so it does not stop a
 * watching forwarder, which says why it cannot reach the server (`runForwarding`). A credential the
 * server refuses stops it, with that refusal. A board that does not name this build's form, as one
 * another build made, or one whose provisioning was cut short, is refused before it serves. Once it
 * serves, nothing the board holds ends it or holds up another member's request: what it cannot read is
 * said (`sayingOnce`), and refuses at most the request whose decision needs it. It removes its record
 * when it stops, making a connection for that where it has none, so the next forwarder serves at once; where
 * the server does not answer in time (`patienceOf`), the record lapses by itself.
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
  const { clock } = timing;
  const { credential } = await mintUser({ account: config.issuer, signingSeed: input.trim(), name: 'forwarder', permissions: forwarderPermissions() });
  const holder = randomBytes(8).toString('hex');
  const patience = patienceOf({ ...timing, signal });
  const connection = reconnecting(() => patience.asking(() => connectWith(config, credential, { ...timing, signal }, { patience })), config.server, { signal });
  const issued = issuedMembers();
  const settled = settledRetirements();
  const awaited = awaitedMessages(settled);
  const lists = publishedKeys(BUCKETS.addressable);
  const retirements = publishedKeys(BUCKETS.retired);
  const mostReturned = watch === undefined ? Infinity : MOST_RETURNED;
  const sayFault = sayingOnce(emit);
  const record = heldRecordOf(connection, holder, timing, patience);
  const isAnotherRunning = () => connection.whileOpen((client) => hasForwarder(client, clock.now()));
  return runForwarding({
    where: config.server,
    take: async () => {
      await connection.whileOpen((client) => refuseToServeAnotherForm(client.jsm, config.server));
      if (await isAnotherRunning()) throw new BoardRefusal('forwarder-running', 'a forwarder already runs for this board; its record in the forwarders bucket is live');
      await record.put();
    },
    open: (progressed) => connection.whileOpen((client) => listsPublished(client, { grantsNow: () => readGrants(grants), lists, sayFault, progressed })),
    pass: (progressed, stopped) => connection.whileOpen((client) => forwardOnce(client, { grantsNow: () => readGrants(grants), issued, settled, awaited, lists, retirements, mostReturned, sayFault, progressed, stopped }, timing)),
    renew: record.put,
    outlives: isConnectionLost,
    release: record.letGo,
    close: () => connection.close(),
  }, { watch, emit, signal, timing });
}

/**
 * A forwarder's own record in the `forwarders` bucket. `put()` writes it, live for the lease from now. `letGo()`
 * removes it where a put was ever asked for, whether or not it was answered, since the server may hold it; it
 * asks nothing where none was, and a failure of it is none of the run's.
 *
 * @param {ReturnType<typeof reconnecting>} connection
 * @param {string} holder the key of the record
 * @param {import('../timing.mjs').Timing} timing the clock and the lease
 * @param {import('./letting-go.mjs').Patience} patience the run's, which bounds `letGo()`
 */
export function heldRecordOf(connection, holder, timing, patience) {
  let mayBeHeld = false;
  return {
    put: () => connection.whileOpen(async (client) => {
      const records = await client.bucket(BUCKETS.forwarders);
      mayBeHeld = true;
      await records.put(holder, serialiseForwarderRecord(forwarderRecord(holder, timing.clock.now(), timing.leases.forwarder)));
    }),
    letGo: async () => {
      if (!mayBeHeld) return;
      await patience.within(connection.lettingGo(async (client) => (await client.bucket(BUCKETS.forwarders)).delete(holder))).catch(() => {});
    },
  };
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

/** What a fault of a pass's own work in publishing is said to be at. */
const [THE_LISTS, THE_RETIREMENTS] = ['the lists of whom each member may address', 'the successors of retired members'];
/** What a fault met in looking for the requests that wait is said to be at. */
const THE_WAITING = 'the requests that wait';

/**
 * Publishes whom each member may address (`opening`). A fault of the publishing's own is said, and the first pass
 * publishes again what is left, but for the reading of the grants tables, which is thrown.
 *
 * @param {object} client a forwarder's client
 * @param {object} run `grantsNow`, `lists`, `sayFault` and `progressed`, as `forwardOnce` takes them
 */
export async function listsPublished(client, { grantsNow, lists, sayFault, progressed: report }) {
  const { step } = passInSteps({ sayFault, progressed: report, stopped: () => false });
  await answeredWalk(opening(), {
    [PASS_ASKS.followPublished]: () => step(THE_LISTS, (progressed) => lists.follow(client, progressed)),
    [PASS_ASKS.grants]: () => grantsNow(),
    [PASS_ASKS.publishLists]: ({ grants }) => step(THE_LISTS, (progressed) => lists.publish(client, listsGiven(grants), progressed)),
  }, "a forwarder's opening");
}

/**
 * One pass (`forwardingPass`), its asks answered by the server and the grants tables.
 *
 * A fault of a step's own work, but for the reading of the grants tables, is said, and the steps after it are
 * made all the same (`passInSteps`). A pass the connection's closing cuts short keeps what it decided, and the
 * next goes on from there; each record is written once, so a decision cut short is made again whole.
 *
 * @param {object} client a forwarder's client
 * @param {object} pass
 * @param {() => Promise<import('../grants.mjs').Grants>} pass.grantsNow reads the grants tables
 * @param {ReturnType<typeof issuedMembers>} pass.issued held for the run, as each of these is
 * @param {ReturnType<typeof settledRetirements>} pass.settled
 * @param {ReturnType<typeof awaitedMessages>} pass.awaited
 * @param {ReturnType<typeof publishedKeys>} pass.lists whom each member may address
 * @param {ReturnType<typeof publishedKeys>} pass.retirements the successor of each member retired
 * @param {number} [pass.mostReturned] the most messages it returns, as `returnedToSenders` takes it
 * @param {import('../forwarder/faults-said.mjs').SayFault} pass.sayFault
 * @param {() => Promise<void>} pass.progressed
 * @param {(error: unknown) => boolean} pass.stopped
 * @param {import('../timing.mjs').Timing} timing
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number }, faults: import('../grants.mjs').GrantsFault[], stopped?: true }>}
 *   what `passInSteps` counts, with the faults of the grants, and `stopped` where the run's stop ended a step
 * @throws what the server or the connection raised, and what `grantsNow` and `progressed` throw, but for the run's stop
 */
export async function forwardOnce(client, { grantsNow, issued, settled, awaited, lists, retirements, mostReturned, sayFault, progressed: report, stopped }, timing) {
  const { step, decided, done } = passInSteps({ sayFault, progressed: report, stopped });
  const now = () => timeText(timing.clock.now());
  const { faults } = await answeredWalk(forwardingPass(), {
    [PASS_ASKS.followPublished]: async () => {
      await step(THE_LISTS, (progressed) => lists.follow(client, progressed));
      await step(THE_RETIREMENTS, (progressed) => retirements.follow(client, progressed));
    },
    [PASS_ASKS.lastWaiting]: async () => {
      let last = null;
      await step(THE_WAITING, async () => { last = await lastWaiting(client, sayFault); });
      return last;
    },
    [PASS_ASKS.grants]: () => grantsNow(),
    [PASS_ASKS.publishLists]: ({ grants }) => step(THE_LISTS, (progressed) => lists.publish(client, listsGiven(grants), progressed)),
    [PASS_ASKS.decide]: ({ grants, last }) => decided((progressed) => decidedUnder(client, { grants, last, issued, sayFault, progressed, stopped, now: now() })),
    [PASS_ASKS.publishRetirements]: ({ grants }) => step(THE_RETIREMENTS, (progressed) => retirements.publish(client, retirementsGiven(grants), progressed)),
    [PASS_ASKS.return]: ({ grants }) => step('the messages of retired members', (progressed) => returnedToSenders(natsReturnStore(client, sayFault), { grants, grantsNow, settled, now: now(), most: mostReturned, progressed })),
    [PASS_ASKS.undeliverable]: () => step('the messages no session was in reach to read', (progressed) => undeliverableDecided(natsUndeliverableStore(client, sayFault), awaited, { grantsNow, timing, here: THIS_HOST, sayFault, progressed })),
    [PASS_ASKS.publishThreads]: ({ grants }) => step('the entries of threads', (progressed) => threadsPublished(client, { grants, sayFault, progressed })),
  }, "a forwarder's pass");
  return { ...done(), faults };
}

/**
 * Decides, one at a time and oldest first, the requests that wait up to `last`, those of each member
 * `grants` and `issued` name, and calls `progressed` after each is looked at and its outcome held, so a
 * pass of many requests reports its work as it goes and one that stops partway reports only what it
 * finished. A member issued a credential and since dropped from the tables can still write its slots while
 * that credential lasts, so its requests are refused, as from a member the grants do not define, rather
 * than left to wait. A request of any other member is passed over.
 *
 * It walks the requests of every member at once, up to `last`, and passes over any written since. So it asks
 * the server nothing where none waits, members that go on writing do not keep it from ending, and a request
 * that stays in its slot holds up no other. A step of the walk the server leaves unanswered is said and ends the
 * walk with what it decided, and the next call walks from the start.
 *
 * It calls `progressed` too after each credential newly issued it reads and each fact of a message's log, as
 * either may be many; nothing of the request is written by then.
 *
 * Where what it throws is the run's own stop (`stopped(error)`), it ends there, with what it decided and
 * `stopped`. It throws on what the server or the connection raised, and what `progressed` throws. A fault
 * met in the work of one request is said and holds up no other (`pastFaults`): the request it was
 * met in is refused, so its member is told at once rather than left waiting on a forwarder that runs.
 *
 * @param {object} client a forwarder's client
 * @param {{ grants: object, last: { seq: number } | null, issued: Pick<ReturnType<typeof issuedMembers>, 'since'>, sayFault: (at: string, error: unknown) => void, progressed: () => Promise<void>, stopped: (error: unknown) => boolean, now: string }} pass
 *   `last` is the newest request to decide, as `lastWaiting` gave it before the tables `grants` come from
 *   were read
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number }, stopped?: true }>}
 */
export async function decidedUnder(client, { grants, last, issued, sayFault, progressed: report, stopped, now }) {
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  const { progressed, threw } = reportedSteps(report);
  const run = { grants, sayFault, now, progressed, threw };
  if (last === null) return { pass };
  try {
    const fromIssued = await ofAReadPastFaults(() => issued.since(client, sayFault, progressed), { at: 'whom credentials were issued to', sayFault, threw, otherwise: () => [] });
    const owners = byDigest(membersToDecide(requesters(grants), fromIssued));
    for await (const request of waitingThrough(client, last.seq, sayFault)) {
      const owner = owners.get(SUBJECTS.requestOwner(request.subject));
      const outcome = owner === undefined ? undefined : await settledPastFaults(client, request, owner, run);
      if (Object.hasOwn(pass, outcome)) pass[outcome] += 1;
      await progressed();
    }
  } catch (error) {
    if (!stopped(error)) throw error;
    return { pass, stopped: true };
  }
  return { pass };
}

/** What a step of the walk over the waiting requests does with a fault of its own: says it, and gives no request. */
const endingTheWalk = (sayFault) => ({ at: THE_WAITING, sayFault, otherwise: () => null });

/**
 * @param {object} client a forwarder's client
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault
 * @returns {Promise<{ seq: number } | null>} the newest request that waits, whoever's it is; null where none
 *   does, or the server left it unanswered, which is said
 */
export function lastWaiting(client, sayFault) {
  return ofAReadPastFaults(() => client.last(REQUESTS, SUBJECTS.requests), endingTheWalk(sayFault));
}

/** The requests that wait up to the place `through`, oldest first, each read once the one before it is done with. */
async function* waitingThrough(client, through, sayFault) {
  for (let from = 1; from <= through;) {
    const place = from;
    const request = await ofAReadPastFaults(() => client.first(REQUESTS, SUBJECTS.requests, place), endingTheWalk(sayFault));
    if (request === null || request.seq > through) return;
    yield request;
    from = request.seq + 1;
  }
}

/** Each member by the digest its slots' subjects name it by. */
function byDigest(members) {
  return new Map(members.map((member) => [SUBJECTS.requestOwner(SUBJECTS.request(member, 0)), member]));
}

/** Decides a request and appends its outcome, or the refusal of one a fault was met in; resolves to what was appended, if anything. */
async function settledPastFaults(client, request, owner, { grants, sayFault, now, progressed, threw }) {
  const met = { at: `a request of ${owner}`, sayFault, threw };
  const appended = (decided) => appendAndRemove(client, request, decided, sayFault);
  const refusedFor = (error) => ({ decision: faultedDecision({ owner, name: nameOf(request, { owner, sayFault }) }, error) });
  const refusalAppended = (error) => pastFaults(() => appended(refusedFor(error)), { ...met, otherwise: () => undefined });
  const decided = await ofAReadPastFaults(() => decisionOf(client, request, { owner, grants, now, sayFault, progressed }), { ...met, otherwise: refusedFor });
  return pastFaults(() => appended(decided), { ...met, otherwise: refusalAppended });
}

/**
 * Does `work`, one part of deciding a request, and where it meets a fault that is not the board's,
 * says it and does `otherwise` instead, given the fault, so the request is still answered. A fault of
 * the board, or one that reporting progress threw (`threw`), is thrown to the step, where
 * `stepFaultComesTo` decides what it comes to for the pass.
 *
 * @template T
 * @param {() => Promise<T>} work
 * @param {{ at: string, sayFault: import('../forwarder/faults-said.mjs').SayFault, threw?: (error: unknown) => boolean, otherwise: (error: unknown) => T | Promise<T> }} met
 * @returns {Promise<T>}
 */
async function pastFaults(work, met) {
  return pastFaultsBut(isOfTheBoard, work, met);
}

/**
 * `pastFaults` of work that only reads, where a request never answered is the fault of the one read it
 * was met in: a read left unanswered changed nothing, where a write left unanswered may have landed.
 */
async function ofAReadPastFaults(work, met) {
  return pastFaultsBut((error) => isOfTheBoard(error) && !(error instanceof NeverAnswered), work, met);
}

async function pastFaultsBut(endsThePass, work, { at, sayFault, threw = () => false, otherwise }) {
  try {
    return await work();
  } catch (error) {
    if (threw(error) || endsThePass(error)) throw error;
    sayFault(at, error);
    return otherwise(error);
  }
}

function membersToDecide(fromGrants, fromIssued) {
  const named = new Set(fromGrants.map(String));
  return [...fromGrants, ...fromIssued.filter((member) => !named.has(member.toString()))];
}

/**
 * Where every request on this board comes from: the server lets only a member's own credential write
 * the slots named for it, so the slot a request is read from verifies its sender.
 */
const CREDENTIAL = Object.freeze({ verifiedBy: 'credential' });

/** What a request read from its slot is decided as, with the record its decision read. */
async function decisionOf(client, request, { owner, grants, now, sayFault, progressed }) {
  const entry = { owner, name: nameOf(request, { owner, sayFault }), text: textOf(request) };
  const record = await recordFor(client, entry, { filters: () => postFiltersUnder(grants, owner), sayFault, progressed });
  return { record, decision: decideRequest({ record, grants, entry, origin: CREDENTIAL, now }) };
}

/** Appends a request's decision, and removes the request once the record holds its outcome; resolves to the outcome appended, if any. */
async function appendAndRemove(client, request, { record, decision }, sayFault) {
  const outcome = await append(client, record, decision, sayFault);
  if (outcome === undefined) return undefined;
  await client.jsm.streams.deleteMessage(REQUESTS, request.seq, false).catch(() => {});
  return outcome;
}

/** The name a request is under, none where its headers do not give one or cannot be read, which is said. */
function nameOf(request, { owner, sayFault }) {
  return readOr(`a request of ${owner}`, () => {
    const name = request.headers?.get(REQUEST_NAME_HEADER);
    if (!name) throw new BoardRefusal('bad-record', 'its headers do not name it, as every request of a member\'s is named');
    return name;
  }, sayFault).value ?? '';
}
