import { BoardId } from '../../../../src/ids.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { applyBaseline } from '../../../../src/member-events.mjs';
import { armedReceiverOf } from '../../../../src/member-record.mjs';
import { ownPresenceOf } from '../../../../src/member-state.mjs';
import { framed } from '../../../../src/receiver/frame.mjs';
import { ASKS, RECEIVER_WALK, receiverWalk } from '../../../../src/receiver/receiver-walk.mjs';
import { SessionId } from '../../../../src/session-id.mjs';
import { answeredWalk } from '../../../../src/walk.mjs';

export const critic = MemberId.parse('run/critic');
export const builder = MemberId.parse('run/builder');
export const session = SessionId.parse('the-session');

/** The receiver a case walks, and a newer one armed for the same member. */
export const [RECEIVER, NEWER] = ['01JDQ0000000000000000R0001', '01JDQ0000000000000000R0002'].map((id) => BoardId.parse(id));

/** The interval the cases' receivers keep between wakes unless a case gives its own. */
export const INTERVAL = 1000;

/** The presence lease the cases' receivers keep their waiter lease on, unless a case gives its own. */
export const PRESENCE_MS = 30_000;
export const TURN_LEASE_MS = 600_000;

/** The bound the cases' receivers watch their harness process for once asked to stop, unless a case gives its own. */
export const HARNESS_END_MS = 1000;

/** The harness process the cases' receivers serve, unless a case gives its own. */
export const HARNESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1765000000.000001' });

/**
 * More asks than any case's walk needs. A receiver's walk answered without a timer would, asking
 * on for ever, hold the process past the watchdog; past this it fails instead.
 */
const MOST_ASKS = 20_000;

/**
 * Counts the asks a receiver's walk makes, however they are answered: call it once for each ask.
 *
 * @returns {() => void} which throws once called more than `MOST_ASKS` times, an answer that fails
 *   and so ends the walk
 */
export function askBound() {
  let asked = 0;
  return () => {
    asked += 1;
    if (asked > MOST_ASKS) throw new Error(`the walk asked more than ${MOST_ASKS} times`);
  };
}

/**
 * `object` with each of its functions counted by `counted` before it runs: for a door's
 * collaborators, a port or a process's effects, through which every ask of a receiver's walk is
 * answered.
 */
export function eachCallCounted(object, counted) {
  return Object.fromEntries(Object.entries(object).map(([name, value]) => [name, typeof value === 'function' ? (...args) => {
    counted();
    return value(...args);
  } : value]));
}

let messages = 0;

/** A message from the builder to the critic, with an id of its own, later than every earlier one's. */
export const messageSaying = (text) => {
  messages += 1;
  const id = BoardId.parse(`01JDQ00000000000000000${String(messages).padStart(4, '0')}`);
  return { id, from: builder, thread: id, text, verifiedBy: 'credential' };
};

export const frameFor = (message, maxBytes) => framed(message, { reader: critic, maxBytes });

/**
 * A member's presence as the board's `ownPresence` answers it: a member's with no record
 * (`ownPresenceOf`), with `facts` over it. So a fact the board always gives is there where a case
 * leaves it out.
 */
export const presenceWith = (facts = {}) => ({ ...ownPresenceOf(undefined, { now: 0, harnessLives: 'unknown' }), ...facts });

const RUNNING = Object.freeze({ stopped: false, sessionEnded: false });

/**
 * One receiver's walk (`receiverWalk`) for the critic's `session`, with `INTERVAL` between wakes,
 * `PRESENCE_MS` of presence and `HARNESS_END_MS` of watch for its harness's end unless `input` says otherwise, its asks answered from values.
 *
 * The time starts at 0 and moves only by a sleep and by a look that finds nothing, each by its
 * length. A look gives the oldest of `unread` on the board by then, a message with an `arrivesAt`
 * being on it from that time on, that no wake this walk committed holds and the look is not told to
 * pass; the count of what waits is of the same messages. `unread` is the case's own list, so a case
 * may add to it as a sender would.
 *
 * Each other observation is a function of the ask and of what the walk has done so far, `seen`:
 * `{ time, looks, commits }`, the time, how many looks it has begun and how many commits it has asked
 * for. `process` answers whether the receiver is stopped or its session has ended, running by
 * default; `armed`, the member's armed receiver, `RECEIVER` by default; `lastWake`, the member's last
 * wake, none by default; `count`, how many messages wait for the run, those a look would give by default; `commit`, whether a wake is committed, as it is by default; `facts`, a
 * message's facts, unread by default; `run`, a command's status, 0 by default; `harnessProcess`, the
 * harness process the session runs in, `HARNESS` by default; `conversations`, what the board holds of that
 * process's conversations, none by default; `says`, what the harness says of one, nothing by default; `presence`, the member's presence as the
 * board's `ownPresence` answers it (`presenceWith`), a member's with no record by default; `record`, `startRun`, `release` and `serving`, nothing. A
 * release gives its messages back to the looks. A function that throws is a failed answer; `next`
 * replaces the looks for a case whose look fails.
 *
 * Every ask but the time's is logged in `asks`, with the `time` it was made at. A walk that asks more
 * than `MOST_ASKS` times fails.
 *
 * @returns {Promise<object>} the walk's outcome
 */
export async function walked(input, observations = {}, asks = []) {
  const { unread = [], process = () => RUNNING, armed = () => RECEIVER, lastWake = () => undefined, commit = () => true } = observations;
  const { facts = () => ({ delivered: 'then' }), run = () => ({ status: 0 }), harnessProcess = () => HARNESS, presence = () => presenceWith(), record = () => {}, release = () => {}, startRun = () => {}, conversations = () => ({ prompted: [], holding: [] }), says = () => undefined, attached = () => {}, next, count = () => waiting().length } = observations;
  const handed = new Set();
  const seen = { time: 0, looks: 0, commits: 0 };
  const waiting = (except = []) => unread.filter(({ id, arrivesAt = 0 }) => arrivesAt <= seen.time && !handed.has(id.toString()) && !except.map(String).includes(id.toString()));
  const look = ({ except, timeout }) => {
    const [found] = waiting(except);
    if (found === undefined) seen.time += timeout;
    return found;
  };
  const answers = {
    [ASKS.process]: process,
    [ASKS.time]: () => seen.time,
    [ASKS.harnessProcess]: harnessProcess,
    [ASKS.armed]: armed,
    [ASKS.presence]: presence,
    [ASKS.record]: record,
    [ASKS.startRun]: startRun,
    [ASKS.conversations]: conversations,
    [ASKS.says]: says,
    [ASKS.lastWake]: lastWake,
    [ASKS.wait]: ({ ms }) => { seen.time += ms; },
    [ASKS.next]: (ask) => {
      seen.looks += 1;
      return (next ?? look)(ask, seen);
    },
    [ASKS.count]: count,
    [ASKS.commit]: (ask) => {
      const committed = commit(ask, seen);
      seen.commits += 1;
      if (committed) for (const id of ask.ids) handed.add(id);
      return committed;
    },
    [ASKS.facts]: facts,
    [ASKS.release]: (ask) => {
      release(ask, seen);
      for (const id of ask.ids) handed.delete(id);
    },
    [ASKS.run]: run,
    [ASKS.serving]: () => {},
    [ASKS.attached]: attached,
    [ASKS.keptReads]: () => {},
  };
  const counted = askBound();
  const logged = Object.fromEntries(Object.entries(answers).map(([kind, answer]) => [kind, (ask) => {
    counted();
    if (kind !== ASKS.time) asks.push({ ...ask, time: seen.time });
    return answer(ask, seen);
  }]));
  return answeredWalk(receiverWalk({ member: critic, session, interval: INTERVAL, presence: PRESENCE_MS, turnLease: TURN_LEASE_MS, harnessEnd: HARNESS_END_MS, receiver: RECEIVER, ...input }), logged, RECEIVER_WALK);
}

/**
 * The kinds of the asks in `asks`, in order, but the process's, its harness process's, the armed
 * receiver's and the telling of whoever started it: the board's writes and looks, and the waits.
 */
export const boardAsks = (asks) => asks.map(({ ask }) => ask).filter((ask) => ![ASKS.process, ASKS.harnessProcess, ASKS.armed, ASKS.serving, ASKS.attached, ASKS.keptReads].includes(ask));

/** The events the walk recorded on the member's record, in order, each with the time it was asked at. */
export const recorded = (asks) => asks.filter(({ ask }) => ask === ASKS.record).map(({ event, time }) => ({ ...event, time }));

/** The kinds of the events the walk recorded on the member's record, in order. */
export const recordedKinds = (asks) => recorded(asks).map(({ kind }) => kind);

/** Where a walk's time, which starts at 0, lies since the epoch, as a member's record holds a time. */
export const SINCE_EPOCH = 1_700_000_000_000;

/** An event a walk records, with its times as the member's record holds them: since the epoch. */
export const onTheBoard = ({ time: _time, at, until, ...event }) => ({ ...event, at: SINCE_EPOCH + at, ...(until === undefined ? {} : { until: SINCE_EPOCH + until }) });

/**
 * The member's record as the board keeps it, for a walk's `armed` and `record` observations: each
 * event recorded is applied by the record's own rules (`applyBaseline`), and the armed receiver is
 * the record's waiter. `arm(event)` records an event of another writer, such as a newer receiver's
 * arming, its times on the walk's clock; `current()` is the record now.
 */
export function keptRecord() {
  let record;
  const apply = (event) => {
    record = applyBaseline(record, onTheBoard(event)) ?? record;
    return record;
  };
  return {
    armed: () => armedReceiverOf(record),
    record: ({ event }) => apply(event),
    arm: apply,
    current: () => record,
  };
}
