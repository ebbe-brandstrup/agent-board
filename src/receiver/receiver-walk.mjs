import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { fitsWake, framed, RENEWAL_NOTE, wakeRoom, wakeText } from './frame.mjs';
import { harnessEnded } from './harness-end.mjs';
import { handOverCommand } from './harness-rows.mjs';

/** The kinds of ask a receiver's walk makes, each answered as `receiverWalk` says. */
export const ASKS = Object.freeze({
  process: 'process', time: 'time', harnessProcess: 'harness-process', armed: 'armed', record: 'record', startRun: 'start-run',
  lastWake: 'last-wake', wait: 'wait', next: 'next', count: 'count', commit: 'commit', facts: 'facts', release: 'release', run: 'run',
});

/** A receiver's walk, as an ask nothing answers names it (`answeredWalk`). */
export const RECEIVER_WALK = "a receiver's walk";

/** How many times a receiver renews its waiter lease within the lease each renewal writes. */
export const RENEWALS_PER_LEASE = 3;

/**
 * The longest a receiver waits on the board at once. Between waits it learns whether a newer
 * receiver was armed, whether its session has ended and whether it is asked to stop, so this is
 * the longest it waits on after any of those holds.
 */
export const WAIT_SLICE_MS = 500;

const NOW = Object.freeze({ ask: ASKS.time });

/**
 * The rule of one receiver of a member's session, as the asks it makes of the board, its process
 * and the time: it arms itself as the member's receiver, keeps the member's record of it as its
 * waiter (`armedWaiter`), and wakes the session through the harness's row with the member's unread
 * messages.
 *
 * **A wake** carries the oldest unread messages not yet handed to the session's run, as many as fit
 * within the row's `maxBytes` (`wakeText`), framed by `framed`, and says how many more wait. What
 * does not fit is left on the board, unread and not handed, for a later wake. The receiver wakes the
 * session at most once per `interval`: it waits until `interval` has passed since the member's last
 * wake, which the board holds, so the bound holds across the receivers of the member however many
 * messages arrive. A last wake later than now, as a clock set ahead would record, counts as now, so
 * it holds a wake back one interval at most.
 *
 * **A wake is one fact, committed whole** before it is made: the receiver gathers it writing
 * nothing, checks it still owns the member, and commits which messages it hands to the run and
 * when, following the last wake it knows of. A receiver that must end before the commit, or whose
 * commit fails, leaves nothing recorded. A commit the board refuses, because another receiver of the
 * run handed one of its messages first or another receiver woke the session since the last wake
 * this one knows of, records nothing, and the receiver looks again once the interval since the
 * member's last wake has passed. Where the board still holds the last wake the refused commit
 * followed, the refused commit's own time counts as the last wake, so the receiver looks again an
 * interval after it. A message whose read the board holds once the wake is committed is left out of
 * it.
 *
 * **A receiver settles nothing**: a message stays unread until a session's own prompt-side event
 * marks it read. A run of a session is handed each message at most once, whether or not its read is
 * ever recorded, apart from the run's start, which is not ordered against the run's other
 * receivers. A receiver that starts a new run of its session starts it once it is armed and before
 * it waits for anything, handed nothing, so a message handed to an earlier run and never read, as
 * one whose process ended before it showed the message, is handed to the new run, as it is to the
 * member's next session. A command hand-over that fails is reported for each message it held, and
 * those messages are released from the run's hand-overs, so the run is handed them again at the next
 * look the interval allows.
 *
 * **A receiver renews itself at its row's longest wait**, `longestWait`, counted from the walk's
 * first ask of the time, before it reads its harness process and arms, as its harness counts a
 * hook's time from the hook's start; what the door does before running the walk is not counted, and
 * the row's longest wait leaves room for it. So its harness never ends it first: a receiver whose row
 * hands over by exiting commits a wake of no message and hands over `RENEWAL_NOTE`, whose turn arms
 * the session's next receiver, so an idle session stays reachable however long it is idle. The interval does not hold a renewal
 * back, since the session would hear nothing after it. A renewal the board refuses, because another
 * receiver woke the session since this one's last known wake, ends the receiver as displaced by a
 * newer one, waking nothing. A row with no longest wait never renews. A `timeout`, counted from the
 * arming, before the row's longest wait ends the receiver quietly, waking nothing, so no setting wakes the session more often
 * than the interval allows.
 *
 * The receiver does not arm where its session has already ended, it is asked to stop, or it is
 * given no time left (a `timeout` of 0 or less), which ends it at its timeout. It ends,
 * handing nothing more over, once a newer receiver is armed for the member or none is, once its
 * session has ended, once it is asked to stop, at its timeout or at its row's longest wait; it
 * checks each before every look and again before committing a wake. A row that hands over by
 * exiting ends the receiver at its first wake.
 *
 * **A receiver keeps its member's record** (`armedWaiter`): it arms by recording its arming, with its
 * waiter lease of `presence` and its harness process, and renews that waiter lease a
 * `RENEWALS_PER_LEASE`th of it apart while it waits. Before its walk returns, so before an exit
 * hand-over's process ends, whatever ended it, it records its waiter ended: the member's waiter is not
 * attached once nothing of its session is waiting for a message, rather than for the rest of the
 * lease. Where its session has ended by then, whatever it saw first, it records first that its
 * harness process ended. A receiver retired by a newer arming changes nothing of the record, as the
 * record's rules decide. A receiver that ends by a thrown error records its end the same way where
 * the board can still be reached, and throws its error: a write that fails too does not replace it.
 *
 * Each ask is of the walk's member, and is answered by the value passed back to `next`, as
 * `answeredWalk` runs it; an answer that fails is thrown into the walk at its ask:
 * - `{ ask: ASKS.process }`: `{ stopped, sessionEnded }`, whether the receiver is asked to stop and whether its session has ended.
 * - `{ ask: ASKS.time }`: the time, in milliseconds.
 * - `{ ask: ASKS.harnessProcess }`: the harness process the session runs in, undefined where it cannot be read.
 * - `{ ask: ASKS.armed }`: the member's armed receiver, undefined where none is armed.
 * - `{ ask: ASKS.record, event }`: anything, once `event` (`member-events.mjs`) is recorded on the member's record.
 * - `{ ask: ASKS.startRun, session }`: nothing, once a new run of `session` is started.
 * - `{ ask: ASKS.lastWake }`: the time of the member's last wake, undefined where it was never woken.
 * - `{ ask: ASKS.wait, ms }`: nothing, once `ms` milliseconds have passed.
 * - `{ ask: ASKS.next, session, timeout, except }`: the oldest unread message to the member not handed
 *   to `session`'s run nor in `except`, waiting up to `timeout` milliseconds; undefined where none comes.
 * - `{ ask: ASKS.count, session }`: how many unread messages wait for `session`'s run.
 * - `{ ask: ASKS.commit, session, ids, at, follows }`: whether the board committed the wake.
 * - `{ ask: ASKS.facts, reader, id }`: the message's facts as `reader` is shown them.
 * - `{ ask: ASKS.release, session, ids }`: nothing, once the messages `ids` are no longer handed to `session`'s run.
 * - `{ ask: ASKS.run, argv }`: `{ status }` once the command has run, 0 where it succeeded.
 *
 * @param {object} input
 * @param {MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {SessionId} input.session the harness's session, whose run each wake hands messages to
 * @param {boolean} [input.newRun] whether this receiver starts a new run of its session
 * @param {number} [input.timeout] milliseconds after which the receiver ends, where that comes before its row's `longestWait`
 * @param {number} input.harnessEnd the board's harness-end lease, as `harnessEnded` watches for it
 * @param {number} input.presence the board's presence lease: the milliseconds each arming and renewal
 *   of the receiver's waiter lease keeps the member present
 * @param {number} input.interval the board's wake interval: the fewest milliseconds between two
 *   wakes, above 0, as the board's configuration holds it
 * @param {BoardId} input.receiver this receiver's own id
 * @returns {Generator<object, { handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }, unknown>} whose result is the ids handed
 *   over, the hand-overs that failed, and why it ended: `handed-over` or `renewed` (with the `exit` its
 *   row makes), `newer-receiver`, `not-armed`, `session-ended`, `stopped` or `timeout`
 * @throws {BoardRefusal} `bad-record`, before any ask, for a session that is not a `SessionId`; any
 *   failed answer it does not take as the board's answer, a failure to commit a wake included
 */
export function* receiverWalk({ member, harness, session, newRun = false, timeout = Infinity, interval, presence, harnessEnd, receiver }) {
  requireSessionId(session);
  const startedAt = yield NOW;
  const outcome = { handedOver: [], failed: [] };
  const endedFirst = endedInItsProcess(yield { ask: ASKS.process });
  if (endedFirst !== undefined) return { ...outcome, ended: endedFirst };
  if (timeout <= 0) return { ...outcome, ended: 'timeout' };
  const { waiter, renewalDue } = yield* armedWaiter({ session, receiver, presence });
  let ended;
  try {
    ended = yield* served({ member, harness, session, newRun, startedAt, timeout, interval, receiver, waiter, renewalDue, outcome });
  } catch (error) {
    yield* waiterEndedQuietly(waiter, harnessEnd);
    throw error;
  }
  yield* waiterEnded(waiter, harnessEnd);
  return ended;
}

/**
 * Arms a receiver as its member's by recording what the receiver is on the member's record
 * (`member-events.mjs`). Every event names the receiver as the waiter and its session, and carries
 * the receiver's time as `at`.
 *
 * It arms with one event (`waiter-armed`), in place of the receiver it reads armed just before,
 * which makes the receiver the member's armed receiver, the record's waiter, with a lease of
 * `presence` and the harness process the receiver serves, read before arming, so no reader sees the
 * receiver armed and not yet present. The read sees every arming that landed before it, so an arming
 * is left out only where another receiver armed between that read and the write, or where the write
 * is made again after a newer arming; this receiver is then not armed. Which record each later event
 * changes is the record's rules' to decide: a renewal (`renewed`) and a waiter's end (`waiter-ended`)
 * apply only while the record holds this receiver as its waiter, so a receiver a newer arming
 * retired renews and ends nothing, however it ends.
 *
 * @returns {Generator<object, { waiter: object, renewalDue: number }, unknown>} whose result is the
 *   armed waiter, as `waiterEnded` ends it, and when the next renewal of its lease is due,
 *   `RENEWALS_PER_LEASE` to a lease
 */
export function* armedWaiter({ session, receiver, presence }) {
  const harness = yield { ask: ASKS.harnessProcess };
  const replaces = yield { ask: ASKS.armed };
  const waiter = { session, receiver, presence, harness };
  return { waiter, renewalDue: yield* leased(waiter, 'waiter-armed', { harness, replaces }) };
}

/** Records `kind` with a waiter lease of `presence` from now, and says when its renewal is due. */
function* leased(waiter, kind, fields = {}) {
  const at = yield NOW;
  yield* recorded(waiter, kind, { at, until: at + waiter.presence, ...fields });
  return at + waiter.presence / RENEWALS_PER_LEASE;
}

function* recorded({ session, receiver }, kind, fields) {
  yield { ask: ASKS.record, event: { kind, session, waiter: receiver, ...fields } };
}

/**
 * Records the waiter ended, so it is not attached for the rest of its lease; first, where its
 * session has ended by then, the end of the harness process its arming recorded (`harnessEnded`).
 */
function* waiterEnded(waiter, harnessEnd) {
  if (yield* harnessEnded(harnessEnd, ASKS)) yield* recorded(waiter, 'harness-ended', { at: yield NOW, harness: waiter.harness });
  yield* recorded(waiter, 'waiter-ended', { at: yield NOW });
}

/** Where recording the end fails too, the error being thrown stays the one the caller learns of; the waiter lapses with its lease. */
function* waiterEndedQuietly(waiter, harnessEnd) {
  try {
    yield* waiterEnded(waiter, harnessEnd);
  } catch {
    // reported by the error that ended the receiver
  }
}

/** Serves the session as the member's armed receiver until the receiver must end; `receiverWalk` says how. */
function* served({ member, harness, session, newRun, startedAt, timeout, interval, receiver, waiter, renewalDue: firstRenewalDue, outcome }) {
  if (newRun) yield { ask: ASKS.startRun, session };
  const handOver = HAND_OVERS[harness.handOver.by];
  const { deadline, renews } = endOf({ longestWait: harness.longestWait, startedAt, now: yield NOW, timeout });
  let lastWake = yield { ask: ASKS.lastWake };
  let wakeFrom = nextWakeFrom(lastWake, interval, yield NOW);
  let renewalDue = firstRenewalDue;
  for (;;) {
    const ended = yield* whyItMustEnd(receiver);
    if (ended !== undefined) return { ...outcome, ended };
    let now = yield NOW;
    if (now >= deadline) return { ...outcome, ...(renews ? yield* handOver.atLongestWait({ harness, session, lastWake }) : { ended: 'timeout' }) };
    if (now >= renewalDue) {
      renewalDue = yield* leased(waiter, 'renewed');
      now = yield NOW;
    }
    const { sleep, look } = pauseBefore({ now, deadline, renewalDue, wakeFrom });
    if (sleep !== undefined) {
      yield { ask: ASKS.wait, ms: sleep };
      continue;
    }
    const first = yield { ask: ASKS.next, session, timeout: look };
    if (first === undefined) continue;
    const gathered = yield* gatheredWake({ member, harness, session, first });
    const endedWhileGathering = yield* whyItMustEnd(receiver);
    if (endedWhileGathering !== undefined) return { ...outcome, ended: endedWhileGathering };
    const waitingAfter = Math.max(0, (yield { ask: ASKS.count, session }) - gathered.length);
    const at = yield NOW;
    if (!(yield { ask: ASKS.commit, session, ids: gathered.map(({ id }) => id.toString()), at, follows: lastWake })) {
      ({ lastWake, wakeFrom } = yield* afterRefusedCommit({ followed: lastWake, at, interval }));
      continue;
    }
    lastWake = at;
    wakeFrom = at + interval;
    const wake = yield* committedWake({ member, gathered, waitingAfter });
    if (wake.ids.length === 0) continue;
    const handedOver = yield* handOver.wake({ harness, session, wake, outcome });
    if (handedOver !== undefined) return { ...outcome, ...handedOver };
  }
}

/**
 * The member's last wake once the board refused a commit made at `at` following `followed`, and
 * the earliest time the receiver may wake its session again: an interval after the board's last
 * wake, or, where the board still holds `followed`, an interval after `at`, the refused commit's
 * time.
 */
function* afterRefusedCommit({ followed, at, interval }) {
  const lastWake = yield { ask: ASKS.lastWake };
  const wokenAt = lastWake === followed ? at : lastWake;
  return { lastWake, wakeFrom: nextWakeFrom(wokenAt, interval, yield NOW) };
}

/**
 * When the receiver stops waiting, and whether it renews then: at its row's longest wait from
 * `startedAt` it renews, as its row does; at a `timeout` from `now` before that it ends quietly.
 */
function endOf({ longestWait, startedAt, now, timeout }) {
  const renewsAt = startedAt + longestWait;
  const endsAt = now + timeout;
  if (renewsAt <= endsAt) return { deadline: renewsAt, renews: true };
  return { deadline: endsAt, renews: false };
}

/**
 * @param {number | undefined} lastWake when the member's session was last woken, as the board holds it
 * @returns {number} the earliest time the session may be woken again; a last wake later than `now` counts as `now`
 */
function nextWakeFrom(lastWake, interval, now) {
  return lastWake === undefined ? -Infinity : Math.min(lastWake, now) + interval;
}

/**
 * How the receiver waits next: it sleeps until the interval allows a wake, and looks otherwise, each
 * for no longer than a slice, nor past its deadline or its waiter lease's next renewal.
 *
 * @returns {{ sleep: number } | { look: number }} milliseconds
 */
export function pauseBefore({ now, deadline, renewalDue, wakeFrom }) {
  const wait = Math.min(WAIT_SLICE_MS, deadline - now, renewalDue - now);
  return now < wakeFrom ? { sleep: Math.min(wait, wakeFrom - now) } : { look: wait };
}

/**
 * The messages of the wake that starts with `first`: it and each next unread message not handed to
 * the run, while their frames fit within the row's bound, gathered without writing anything. The
 * message that does not fit is left as it is.
 *
 * @returns {Generator<object, { id: BoardId, frame: string }[], unknown>}
 */
function* gatheredWake({ member, harness, session, first }) {
  const gathered = [];
  const { maxBytes, lineEndBytes } = harness;
  for (let message = first; message !== undefined; message = yield { ask: ASKS.next, session, timeout: 0, except: gathered.map(({ id }) => id) }) {
    const frame = framed(message, { reader: member, maxBytes: wakeRoom(maxBytes, lineEndBytes), lineEndBytes });
    if (!fitsWake([...gathered.map((each) => each.frame), frame], maxBytes, lineEndBytes)) break;
    gathered.push({ id: message.id, frame });
  }
  return gathered;
}

/**
 * The wake as it is made once committed: the gathered messages whose read the board does not hold,
 * and how many more wait for the run, as counted before the commit. A board's refusal here does not
 * stop a committed wake being made: a message whose read the board refuses to tell is taken as
 * unread.
 *
 * @returns {Generator<object, { ids: string[], text: string }, unknown>}
 */
function* committedWake({ member, gathered, waitingAfter }) {
  const unread = [];
  for (const each of gathered) if (!(yield* isReadAsFarAsKnown(member, each.id))) unread.push(each);
  if (unread.length === 0) return { ids: [], text: '' };
  return { ids: unread.map(({ id }) => id.toString()), text: wakeText(unread.map(({ frame }) => frame), waitingAfter) };
}

/**
 * Each way a row hands a wake over, and what its receiver does at its row's longest wait. An exit
 * hand-over is the receiver's end, and at its longest wait it renews the receiver; a command's goes
 * on, and its row has no longest wait.
 */
const HAND_OVERS = {
  exit: {
    *wake({ harness, wake, outcome }) {
      outcome.handedOver.push(...wake.ids);
      return { ended: 'handed-over', exit: exitOf(harness, wake.text) };
    },
    *atLongestWait({ harness, session, lastWake }) {
      const at = yield NOW;
      if (!(yield { ask: ASKS.commit, session, ids: [], at, follows: lastWake })) return { ended: 'newer-receiver' };
      return { ended: 'renewed', exit: exitOf(harness, RENEWAL_NOTE) };
    },
  },
  command: {
    *wake({ harness, session, wake, outcome }) {
      const { status } = yield { ask: ASKS.run, argv: handOverCommand(harness, { session, text: wake.text }) };
      if (status === 0) outcome.handedOver.push(...wake.ids);
      else yield* failedHandOver({ session, wake, status, outcome });
      return undefined;
    },
    *atLongestWait() {
      return { ended: 'timeout' };
    },
  },
};

/** Reports a command hand-over that failed for each message it held, and releases them, so the run is handed them again. */
function* failedHandOver({ session, wake, status, outcome }) {
  outcome.failed.push(...wake.ids.map((id) => ({ id, status })));
  yield { ask: ASKS.release, session, ids: wake.ids };
}

function exitOf(harness, text) {
  return { stream: harness.handOver.stream, status: harness.handOver.status, text };
}

function endedInItsProcess({ stopped, sessionEnded }) {
  if (stopped) return 'stopped';
  if (sessionEnded) return 'session-ended';
  return undefined;
}

function* whyItMustEnd(receiver) {
  const ended = endedInItsProcess(yield { ask: ASKS.process });
  if (ended !== undefined) return ended;
  const armed = yield { ask: ASKS.armed };
  if (armed === undefined) return 'not-armed';
  if (!receiver.equals(armed)) return 'newer-receiver';
  return undefined;
}

/**
 * Whether the board holds the message's read, as the member, its recipient, is shown it. A receiver
 * asks once its wake is committed: a read is never undone, and a message leaves what a run was
 * handed only once its read is held, so a message seen unread whose hand-over went before this
 * receiver committed is seen read here. That keeps a run from being handed a message it has read,
 * whatever order the board's own reads come in, which is why the question cannot move before the
 * commit. Where the board refuses to answer, the message is taken as unread, since handing a read
 * message again is a second read, which changes nothing, while leaving a committed message out
 * would strand it until the session's next run. Any other error is not the board's answer, such as
 * a fault in the code, and is thrown.
 */
function* isReadAsFarAsKnown(member, id) {
  try {
    return (yield { ask: ASKS.facts, reader: member, id }).read !== undefined;
  } catch (error) {
    if (error instanceof BoardRefusal) return false;
    throw error;
  }
}
