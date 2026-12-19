import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { fitsWake, framed, RENEWAL_NOTE, wakeRoom, wakeText } from './frame.mjs';
import { handOverCommand } from './harness-rows.mjs';

/** The kinds of ask a receiver's walk makes, each answered as `receiverWalk` says. */
export const ASKS = Object.freeze({
  process: 'process', time: 'time', arm: 'arm', armed: 'armed', startRun: 'start-run', lastWake: 'last-wake',
  heartbeat: 'heartbeat', wait: 'wait', next: 'next', count: 'count', commit: 'commit', facts: 'facts', run: 'run',
});

/** A receiver's walk, as an ask nothing answers names it (`answeredWalk`). */
export const RECEIVER_WALK = "a receiver's walk";

/** How many times a waiting receiver renews its heartbeat within the presence lease it writes. */
export const HEARTBEATS_PER_LEASE = 3;

/**
 * The longest a receiver waits on the board at once. Between waits it learns whether a newer
 * receiver was armed, whether its session has ended and whether it is asked to stop, so this is
 * the longest it waits on after any of those holds.
 */
export const WAIT_SLICE_MS = 500;

const NOW = Object.freeze({ ask: ASKS.time });

/**
 * The rule of one receiver of a member's session, as the asks it makes of the board, its process
 * and the time: it arms itself as the member's receiver, keeps the member's heartbeat, and wakes the
 * session through the harness's row with the member's unread messages.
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
 * marks it read. A receiver that starts a new run of its session starts it once it is armed and
 * before it waits for anything. A wake whose command fails is reported for each message it held,
 * which reach only a later run.
 *
 * **A receiver renews itself at its row's longest wait**, `longestWait`, so its harness never ends
 * it first: a receiver whose row hands over by exiting commits a wake of no message and hands over
 * `RENEWAL_NOTE`, whose turn arms the session's next receiver. The interval does not hold a renewal
 * back, since the session would hear nothing after it. A renewal the board refuses, because another
 * receiver woke the session since this one's last known wake, ends the receiver as displaced by a
 * newer one, waking nothing. A row with no longest wait never renews. A `timeout` before the row's
 * longest wait ends the receiver quietly, waking nothing, so no setting wakes the session more often
 * than the interval allows.
 *
 * The receiver does not arm where its session has already ended or it is asked to stop. It ends,
 * handing nothing more over, once a newer receiver is armed for the member or none is, once its
 * session has ended, once it is asked to stop, at its timeout or at its row's longest wait; it
 * checks each before every look and again before committing a wake. A row that hands over by
 * exiting ends the receiver at its first wake. While it waits it renews the member's presence for
 * `presence` milliseconds, a `HEARTBEATS_PER_LEASE`th of that apart.
 *
 * **A receiver that ends while it is still the member's armed one withdraws the member's presence**
 * as the last thing it does, before its walk returns, so before an exit hand-over's process ends,
 * whatever ended it: the member is not present once nothing of its session is waiting for a
 * message, rather than for the rest of the lease its last heartbeat wrote.
 * A receiver a newer one retired leaves presence to the newer one. A receiver that ends by a thrown
 * error withdraws the same way where the board can still be reached, and throws its error: a
 * withdrawal that fails too does not replace it. Presence is withdrawn by a heartbeat of no lease. A
 * newer receiver armed between the check and the withdrawal has its presence withdrawn for at most
 * a third of the lease, until its next heartbeat.
 *
 * Each ask is of the walk's member, and is answered by the value passed back to `next`, as
 * `answeredWalk` runs it; an answer that fails is thrown into the walk at its ask:
 * - `{ ask: ASKS.process }`: `{ stopped, sessionEnded }`, whether the receiver is asked to stop and whether its session has ended.
 * - `{ ask: ASKS.time }`: the time, in milliseconds.
 * - `{ ask: ASKS.arm, receiver }`: nothing, once `receiver` is the member's armed receiver.
 * - `{ ask: ASKS.armed }`: the member's armed receiver, undefined where none is armed.
 * - `{ ask: ASKS.startRun, session }`: nothing, once a new run of `session` is started.
 * - `{ ask: ASKS.lastWake }`: the time of the member's last wake, undefined where it was never woken.
 * - `{ ask: ASKS.heartbeat, lease }`: anything, once the member is present for `lease` milliseconds from now; 0 withdraws it.
 * - `{ ask: ASKS.wait, ms }`: nothing, once `ms` milliseconds have passed.
 * - `{ ask: ASKS.next, session, timeout, except }`: the oldest unread message to the member not handed
 *   to `session`'s run nor in `except`, waiting up to `timeout` milliseconds; undefined where none comes.
 * - `{ ask: ASKS.count, session }`: how many unread messages wait for `session`'s run.
 * - `{ ask: ASKS.commit, session, ids, at, follows }`: whether the board committed the wake.
 * - `{ ask: ASKS.facts, reader, id }`: the message's facts as `reader` is shown them.
 * - `{ ask: ASKS.run, argv }`: `{ status }` once the command has run, 0 where it succeeded.
 *
 * @param {object} input
 * @param {MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {SessionId} input.session the harness's session, whose run each wake hands messages to
 * @param {boolean} [input.newRun] whether this receiver starts a new run of its session
 * @param {number} [input.timeout] milliseconds after which the receiver ends, where that comes before its row's `longestWait`
 * @param {number} input.presence the board's presence lease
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
export function* receiverWalk({ member, harness, session, newRun = false, timeout = Infinity, interval, presence, receiver }) {
  requireSessionId(session);
  const outcome = { handedOver: [], failed: [] };
  const endedFirst = endedInItsProcess(yield { ask: ASKS.process });
  if (endedFirst !== undefined) return { ...outcome, ended: endedFirst };
  yield { ask: ASKS.arm, receiver };
  let ended;
  try {
    ended = yield* served({ member, harness, session, newRun, timeout, interval, presence, receiver, outcome });
  } catch (error) {
    yield* withdrawnQuietly(receiver);
    throw error;
  }
  yield* withdrawnWhileArmed(receiver);
  return ended;
}

function* withdrawnWhileArmed(receiver) {
  if (receiver.equals(yield { ask: ASKS.armed })) yield { ask: ASKS.heartbeat, lease: 0 };
}

/** Where the withdrawal fails too, the error being thrown stays the one the caller learns of; presence lapses with its lease. */
function* withdrawnQuietly(receiver) {
  try {
    yield* withdrawnWhileArmed(receiver);
  } catch {
    // reported by the error that ended the receiver
  }
}

/** Serves the session as the member's armed receiver until the receiver must end; `receiverWalk` says how. */
function* served({ member, harness, session, newRun, timeout, interval, presence, receiver, outcome }) {
  if (newRun) yield { ask: ASKS.startRun, session };
  const handOver = HAND_OVERS[harness.handOver.by];
  const { deadline, renews } = endOf(harness.longestWait, yield NOW, timeout);
  let lastWake = yield { ask: ASKS.lastWake };
  let wakeFrom = nextWakeFrom(lastWake, interval, yield NOW);
  let heartbeatDue = -Infinity;
  for (;;) {
    const ended = yield* whyItMustEnd(receiver);
    if (ended !== undefined) return { ...outcome, ended };
    let now = yield NOW;
    if (now >= deadline) return { ...outcome, ...(renews ? yield* handOver.atLongestWait({ harness, session, lastWake }) : { ended: 'timeout' }) };
    if (now >= heartbeatDue) {
      heartbeatDue = yield* keptHeartbeat(now, presence);
      now = yield NOW;
    }
    const { sleep, look } = pauseBefore({ now, deadline, heartbeatDue, wakeFrom });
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

/** Renews the member's presence for `presence` milliseconds, and says when the next heartbeat is due. */
function* keptHeartbeat(now, presence) {
  yield { ask: ASKS.heartbeat, lease: presence };
  return now + presence / HEARTBEATS_PER_LEASE;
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
 * When the receiver stops waiting, and whether it renews then: at its row's longest wait it renews,
 * as its row does; at a `timeout` before that it ends quietly.
 */
function endOf(longestWait, now, timeout) {
  const renewsAt = now + longestWait;
  if (renewsAt <= now + timeout) return { deadline: renewsAt, renews: true };
  return { deadline: now + timeout, renews: false };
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
 * for no longer than a slice, nor past its deadline or its next heartbeat.
 *
 * @returns {{ sleep: number } | { look: number }} milliseconds
 */
export function pauseBefore({ now, deadline, heartbeatDue, wakeFrom }) {
  const wait = Math.min(WAIT_SLICE_MS, deadline - now, heartbeatDue - now);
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
      else outcome.failed.push(...wake.ids.map((id) => ({ id, status })));
      return undefined;
    },
    *atLongestWait() {
      return { ended: 'timeout' };
    },
  },
};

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
