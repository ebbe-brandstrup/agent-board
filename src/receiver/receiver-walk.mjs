import { isUnread } from '../outcomes.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { fitsWake, framed, RENEWAL_NOTE, wakeRoom, wakeText } from './frame.mjs';
import { handOverCommand } from './harness-rows.mjs';
import { placeNow, takenBack } from './place.mjs';
import { ASKS } from './receiver-asks.mjs';
import { armedInPlaceOf, armedWaiter, leased, RENEWALS_PER_LEASE, waiterEnded, waiterEndedQuietly } from './waiter.mjs';

export { ASKS, RECEIVER_WALK } from './receiver-asks.mjs';
export { armedWaiter, RENEWALS_PER_LEASE } from './waiter.mjs';

/**
 * The longest a receiver waits on the board at once. Between waits it learns whether a newer
 * receiver was armed, whether its session has ended and whether it is asked to stop, so this is
 * the longest it waits on after any of those holds.
 */
export const WAIT_SLICE_MS = 500;

/**
 * How long a receiver standing by waits between two looks, so how long its conversation can wait for its place once its user
 * prompted it, or once the one that serves is gone.
 */
export const STANDING_BY_MS = 2_000;

const NOW = Object.freeze({ ask: ASKS.time });

/** Asks for the member's kept reads, asking no longer than the waiter lease's next renewal, nor than the receiver's own end. */
const keptReadsUntil = (renewalDue, { deadline }) => ({ ask: ASKS.keptReads, until: Math.min(renewalDue, deadline) });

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
 * It wakes nobody before its row's `earliestWake`, counted from the walk's first ask of the time.
 *
 * **A wake is one fact, committed whole** before it is made: the receiver gathers it writing
 * nothing, checks it still owns the member, and commits which messages it hands to the run and
 * when, following the last wake it knows of. A receiver that must end before the commit, or whose
 * commit fails, leaves nothing recorded. A commit the board refuses, because another receiver of the
 * run handed one of its messages first or another receiver woke the session since the last wake
 * this one knows of, records nothing, and the receiver looks again once the interval since the
 * member's last wake has passed. Where the board still holds the last wake the refused commit
 * followed, the refused commit's own time counts as the last wake, so the receiver looks again an
 * interval after it. A message no longer unread, as one read or returned to its sender, once the wake is
 * committed is left out of it.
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
 * newer one, waking nothing. A row with no longest wait never renews. A `timeout`, counted as the longest
 * wait is, before the row's longest wait ends the receiver quietly, waking nothing, so no setting wakes the session more often
 * than the interval allows. What the arming takes, the opening of the board at its first use among it, is
 * taken from both.
 *
 * The receiver does not arm where its session has already ended, it is asked to stop, it is
 * given no time left (a `timeout` of 0 or less), which ends it at its timeout, or its row keeps its
 * run for its harness process and that process cannot be read, since a wake of such a run must name
 * the process holding it; where the process is gone nobody is there to wake, and the messages go to
 * the next run. It ends at its timeout only once the board has answered it, so one whose time was over before then
 * asks the board for the member's presence, which changes nothing there, and a board it cannot reach refuses it
 * `no-board`, whichever step the time ran out in; a local board, a folder it reads, answers it whatever the time. It ends,
 * handing nothing more over, once a newer receiver is armed for the member or none is, once its
 * session has ended, once it is asked to stop, at its timeout or at its row's longest wait; it
 * checks each before every look and again before committing a wake. A row that hands over by
 * exiting ends the receiver at its first wake.
 *
 * **A receiver whose row keeps its run for its harness process stands by for another conversation of that process**, as
 * `placeOf` says: where it is not to serve, or no longer, it hands nothing over, holds nothing of the member's record
 * and looks again each `STANDING_BY_MS`, until it is to arm. Where the one that serves has had no receiver for a presence
 * lease, as in a long turn, each look can ask its harness about that turn, which costs more, so it looks as often as a waiter
 * lease is renewed. A board that cannot be reached ends no receiver that stands by, as one holds nothing there: it looks again
 * until the board answers. Its `timeout` counts from the walk's first ask of the time throughout, standing by and serving.
 * While it serves, it takes back what a conversation of its process that has left was handed (`takenBack`), once it is armed
 * and after each renewal of its waiter lease.
 *
 * **A receiver keeps its member's record** (`armedWaiter`): it arms by recording its arming, with its
 * waiter lease of `presence` and its harness process, and renews that waiter lease a
 * `RENEWALS_PER_LEASE`th of it apart while it waits. Before its walk returns, so before an exit
 * hand-over's process ends, whatever ended it, it records its waiter ended: the member's waiter is not
 * attached once nothing of its session is waiting for a message, rather than for the rest of the
 * lease. Where its session has ended by then, whatever it saw first, it records first that its
 * harness process ended. A receiver retired by a newer arming changes nothing of the record, as the
 * record's rules decide. A receiver that ends by a thrown error records its end the same way where
 * the board can still be reached, and throws its error: a write that fails too does not replace it. On a NATS board
 * a receiver past its stop or its `timeout` goes on until the server has left what it asks unanswered for one
 * request wait (`finishingBy`), and then its end is not recorded, and its waiter lapses with its lease, as a killed
 * receiver's does. Until then the member still reads as attached, so a receiver started at a turn's end is not needed.
 *
 * **A receiver asks again for its member's kept reads** (`askedForKept`): once it is armed and after
 * each renewal of its waiter lease, so a read the board did not answer when the session's model was
 * shown it is asked for while the receiver serves. Each ask ends by the lease's next renewal, so
 * asking never costs the member its lease, and by the receiver's own end, so none keeps it past that; a receiver that is ending does not ask, as the time a
 * stopped receiver has is for recording its end, and the member's next read step asks.
 *
 * Each ask is of the walk's member, and is answered by the value passed back to `next`, as
 * `answeredWalk` runs it; an answer that fails is thrown into the walk at its ask:
 * - `{ ask: ASKS.process }`: `{ stopped, sessionEnded }`, whether the receiver is asked to stop and whether its session has ended.
 * - `{ ask: ASKS.time }`: the time, in milliseconds.
 * - `{ ask: ASKS.harnessProcess }`: the harness process the session runs in, undefined where it cannot be read.
 * - `{ ask: ASKS.armed }`: the member's armed receiver, undefined where none is armed.
 * - `{ ask: ASKS.presence }`: the member's presence from its own record as its last write left it, as the board's `ownPresence`
 *   answers it (`ownPresenceOf`).
 * - `{ ask: ASKS.record, event }`: anything, once `event` (`member-events.mjs`) is recorded on the member's record.
 * - `{ ask: ASKS.startRun, session, holder, keptForItsHolder }`: nothing, once a run of `session` is
 *   started, or kept where `keptForItsHolder` and the harness process `holder` holds it.
 * - `{ ask: ASKS.conversations, holder }`: what the board holds of the conversations of the harness process `holder`, as its
 *   `conversationsUnder` gives it; asked only where the run is kept for `holder`.
 * - `{ ask: ASKS.says, session, ofItsTurn }`: what the harness says of its conversation `session`: `gone`, where it is no more,
 *   and, only where `ofItsTurn`, `running` or `idle`, whether a turn runs in it; undefined where it says neither. Asked only
 *   where the run is kept for a holder.
 * - `{ ask: ASKS.lastWake }`: the time of the member's last wake, undefined where it was never woken.
 * - `{ ask: ASKS.wait, ms }`: nothing, once `ms` milliseconds have passed.
 * - `{ ask: ASKS.keptReads, until }`: anything, once the member's kept reads were asked for, whatever came of it,
 *   by the time `until` at the latest.
 * - `{ ask: ASKS.next, session, holder, timeout, except }`: the oldest unread message to the member not
 *   handed to `session`'s run nor in `except`, waiting up to `timeout` milliseconds; undefined where none comes.
 * - `{ ask: ASKS.count, session, holder }`: how many unread messages wait for `session`'s run; undefined where the
 *   board cannot tell now, which the receiver takes as having found none, so it commits nothing and looks again.
 * - `{ ask: ASKS.commit, session, ids, at, follows, holder }`: whether the board committed the wake.
 *
 * Every ask of `session`'s run names `holder`, the harness process the run is kept for where the row
 * keeps it for one, and undefined otherwise: the board reads and changes the run as that process
 * holds it, so a run another process holds was handed nothing this receiver passes over.
 * - `{ ask: ASKS.facts, reader, id }`: the message's facts as `reader` is shown them.
 * - `{ ask: ASKS.release, session, holder, ids }`: nothing, once the messages `ids` are no longer handed to `session`'s run.
 * - `{ ask: ASKS.run, argv }`: `{ status }` once the command has run, 0 where it succeeded.
 * - `{ ask: ASKS.serving }`: nothing, once whoever started the receiver is told that it is armed and
 *   serves its session; asked after each arming and before the first look that follows, and never by a
 *   receiver that does not arm.
 * - `{ ask: ASKS.attached, receiver }`: nothing, once this receiver's attaching is recorded for its
 *   conversation; asked at most once per walk, once `whyItMustEnd` confirms it is armed on the
 *   member's record or once it enters standby for another conversation of its process (`serving.session`
 *   present), and never by a receiver that fails to start or is displaced before serving.
 *
 * @param {object} input
 * @param {MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {SessionId} input.session the harness's session, whose run each wake hands messages to
 * @param {{ keptForItsHolder: boolean }} [input.runStart] the run of its session this receiver starts,
 *   as its row says (`runStartOf`); undefined where the session's run goes on
 * @param {boolean} [input.atTurnEnd] whether it is started for its session's turn end, so it arms only
 *   where the session needs a receiver of its own (`armingGrounds`)
 * @param {number} [input.timeout] milliseconds from the walk's first ask of the time after which the receiver ends, where that comes before its row's `longestWait`
 * @param {number} input.harnessEnd the board's harness-end lease, as `harnessEnded` watches for it
 * @param {number} input.presence the board's presence lease: the milliseconds each arming and renewal
 *   of the receiver's waiter lease keeps the member present
 * @param {number} [input.turnLease] the board's turn lease, as `hasLeft` counts it; needed where the run is kept for its holder
 * @param {number} input.interval the board's wake interval: the fewest milliseconds between two
 *   wakes, above 0, as the board's configuration holds it
 * @param {BoardId} input.receiver this receiver's own id
 * @returns {Generator<object, { handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }, unknown>} whose result is the ids handed
 *   over, the hand-overs that failed, and why it ended: `handed-over` or `renewed` (with the `exit` its
 *   row makes), `newer-receiver`, `not-armed`, `not-needed`, `session-ended`, `stopped`, `timeout`, or
 *   `harness-process-unknown` where the row keeps its run for its harness process and that process
 *   cannot be read, as when it is quitting or was killed: such a receiver arms nothing and commits no
 *   wake, so every run a row keeps for its process names the process holding it
 * @throws {BoardRefusal} `bad-record`, before any ask, for a session that is not a `SessionId`; any
 *   failed answer it does not take as the board's answer, a failure to commit a wake included
 */
export function* receiverWalk({ member, harness, session, runStart, atTurnEnd = false, timeout = Infinity, interval, presence, turnLease, harnessEnd, receiver }) {
  requireSessionId(session);
  const startedAt = yield NOW;
  const outcome = { handedOver: [], failed: [] };
  const endedFirst = endedInItsProcess(yield { ask: ASKS.process });
  if (endedFirst !== undefined) return { ...outcome, ended: endedFirst };
  const end = endOf({ longestWait: harness.longestWait, startedAt, timeout });
  if (timeout <= 0) {
    yield { ask: ASKS.presence };
    return { ...outcome, ended: 'timeout' };
  }
  const harnessProcess = yield { ask: ASKS.harnessProcess };
  if (runStart?.keptForItsHolder && harnessProcess === undefined) return { ...outcome, ended: 'harness-process-unknown' };
  const input = { member, harness, session, runStart, harnessProcess, startedAt, timeout, end, interval, leases: { presence, turn: turnLease }, receiver, outcome, onAttached: onceAttached(receiver) };
  if (runStart?.keptForItsHolder) return yield* servedInItsPlace({ ...input, harnessEnd });
  const arming = yield* armedWaiter({ session, receiver, presence, harness: harnessProcess, atTurnEnd });
  if (arming === undefined) return { ...outcome, ended: 'not-needed' };
  return yield* servedUntilItEnds({ ...input, arming, harnessEnd });
}

/** One-shot generator recording this receiver's attaching at most once per walk. */
function onceAttached(receiver) {
  let recorded = false;
  return function* recordAttached() {
    if (recorded) return;
    recorded = true;
    yield { ask: ASKS.attached, receiver };
  };
}

/**
 * Serves the session whenever the receiver has the member's place among its process's conversations (`placeOf`), and
 * stands by in between, until it must end.
 */
function* servedInItsPlace({ harnessEnd, ...input }) {
  const { session, receiver, harnessProcess: harness, startedAt, timeout, leases, outcome } = input;
  const own = { session: session.toString(), harness };
  let seenLeft = 0;
  for (let starting = true; ; starting = false) {
    const ended = endedInItsProcess(yield { ask: ASKS.process });
    if (ended !== undefined) return { ...outcome, ended };
    const { place, serving, left } = yield* starting ? placeNow({ own, leases, starting, seenLeft }) : placeOnceReached({ own, leases, seenLeft });
    seenLeft = left ? seenLeft + 1 : 0;
    const now = yield NOW;
    if (now >= startedAt + timeout) return { ...outcome, ended: 'timeout' };
    if (place === 'takes') {
      const arming = yield* armedInPlaceOf(serving.receiver, { session, receiver, presence: leases.presence, harness });
      const served = yield* servedUntilItEnds({ ...input, arming, harnessEnd });
      if (served.ended !== 'newer-receiver') return served;
    } else if (place === 'stands-by') {
      if (serving.session !== undefined) yield* input.onAttached();
      const unservedForLong = now >= serving.servedUntil + leases.presence;
      yield { ask: ASKS.wait, ms: Math.min(unservedForLong ? leases.presence / RENEWALS_PER_LEASE : STANDING_BY_MS, startedAt + timeout - now) };
    } else return { ...outcome, ended: place };
  }
}

/** The receiver's place as `placeNow` sees it, or standing by where the board cannot be reached. */
function* placeOnceReached(look) {
  try {
    return yield* placeNow({ ...look, starting: false });
  } catch (error) {
    if (!(error instanceof BoardRefusal) || error.code !== 'no-board') throw error;
    return { place: 'stands-by', serving: {}, left: false };
  }
}

/** Serves the session as the receiver `arming` armed, and records its waiter's end. */
function* servedUntilItEnds({ arming, harnessEnd, ...input }) {
  const { waiter, renewalDue } = arming;
  yield { ask: ASKS.serving };
  let ended;
  try {
    yield* askedAtEachLease(renewalDue, input);
    ended = yield* served({ ...input, waiter, renewalDue });
  } catch (error) {
    yield* waiterEndedQuietly(waiter, harnessEnd);
    throw error;
  }
  yield* waiterEnded(waiter, harnessEnd);
  return ended;
}

/** What a receiver asks for beside messages, once armed and after each renewal of its waiter lease; `receiverWalk` says what. */
function* askedAtEachLease(renewalDue, { end, session, runStart, harnessProcess: harness, leases }) {
  yield keptReadsUntil(renewalDue, end);
  if (runStart?.keptForItsHolder) yield* takenBack({ session, harness, leases });
}

/** Serves the session as the member's armed receiver until the receiver must end; `receiverWalk` says how. */
function* served({ member, harness, session, runStart, harnessProcess, startedAt, end, interval, leases, receiver, waiter, renewalDue: firstRenewalDue, outcome, onAttached }) {
  const holder = yield* startedRun(session, runStart, harnessProcess);
  const handOver = HAND_OVERS[harness.handOver.by];
  const { deadline, renews } = end;
  let lastWake = yield { ask: ASKS.lastWake };
  let wakeFrom = Math.max(startedAt + harness.earliestWake, nextWakeFrom(lastWake, interval, yield NOW));
  let renewalDue = firstRenewalDue;
  for (;;) {
    const ended = yield* whyItMustEnd(receiver);
    if (ended !== undefined) return { ...outcome, ended };
    yield* onAttached();
    let now = yield NOW;
    if (now >= deadline) return { ...outcome, ...(renews ? yield* handOver.atLongestWait({ harness, session, holder, lastWake }) : { ended: 'timeout' }) };
    if (now >= renewalDue) {
      renewalDue = yield* leased(waiter, 'renewed');
      yield* askedAtEachLease(renewalDue, { end, session, runStart, harnessProcess, leases });
      now = yield NOW;
    }
    const { sleep, look } = pauseBefore({ now, deadline, renewalDue, wakeFrom });
    if (sleep !== undefined) {
      yield { ask: ASKS.wait, ms: sleep };
      continue;
    }
    const first = yield { ask: ASKS.next, session, holder, timeout: look };
    if (first === undefined) continue;
    const gathered = yield* gatheredWake({ member, harness, session, holder, first });
    const endedWhileGathering = yield* whyItMustEnd(receiver);
    if (endedWhileGathering !== undefined) return { ...outcome, ended: endedWhileGathering };
    const waitingNow = yield { ask: ASKS.count, session, holder };
    if (waitingNow === undefined) continue;
    const waitingAfter = Math.max(0, waitingNow - gathered.length);
    const at = yield NOW;
    if (!(yield { ask: ASKS.commit, session, ids: gathered.map(({ id }) => id.toString()), at, follows: lastWake, holder })) {
      ({ lastWake, wakeFrom } = yield* afterRefusedCommit({ followed: lastWake, at, interval }));
      continue;
    }
    lastWake = at;
    wakeFrom = at + interval;
    const wake = yield* committedWake({ member, gathered, waitingAfter });
    if (wake.ids.length === 0) continue;
    const handedOver = yield* handOver.wake({ harness, session, holder, wake, outcome });
    if (handedOver !== undefined) return { ...outcome, ...handedOver };
  }
}

/**
 * Starts the run its row says the receiver starts, if any.
 *
 * @returns {Generator<object, import('../process-identity.mjs').HarnessProcess | undefined, unknown>} the
 *   harness process each wake names as the run's holder, where the row keeps the run for it, which
 *   the walk has read before it gets here; undefined otherwise
 */
function* startedRun(session, runStart, holder) {
  if (runStart === undefined) return undefined;
  yield { ask: ASKS.startRun, session, holder, keptForItsHolder: runStart.keptForItsHolder };
  return runStart.keptForItsHolder ? holder : undefined;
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
 * When the receiver stops waiting, and whether it renews then, both counted from `startedAt`: at its
 * row's longest wait it renews, as its row does; at a `timeout` before that it ends quietly.
 */
function endOf({ longestWait, startedAt, timeout }) {
  return { deadline: startedAt + Math.min(longestWait, timeout), renews: longestWait <= timeout };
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
 * for no longer than a slice, nor past its deadline or its waiter lease's next renewal, and for no
 * time at all where one of those has already passed, as asks for kept reads can take it past one.
 *
 * @returns {{ sleep: number } | { look: number }} milliseconds
 */
export function pauseBefore({ now, deadline, renewalDue, wakeFrom }) {
  const wait = Math.max(0, Math.min(WAIT_SLICE_MS, deadline - now, renewalDue - now));
  return now < wakeFrom ? { sleep: Math.min(wait, wakeFrom - now) } : { look: wait };
}

/**
 * The messages of the wake that starts with `first`: it and each next unread message not handed to
 * the run, while their frames fit within the row's bound, gathered without writing anything. The
 * message that does not fit is left as it is.
 *
 * @returns {Generator<object, { id: BoardId, frame: string }[], unknown>}
 */
function* gatheredWake({ member, harness, session, holder, first }) {
  const gathered = [];
  const { maxBytes, lineEndBytes } = harness;
  for (let message = first; message !== undefined; message = yield { ask: ASKS.next, session, holder, timeout: 0, except: gathered.map(({ id }) => id) }) {
    const frame = framed(message, { reader: member, maxBytes: wakeRoom(maxBytes, lineEndBytes), lineEndBytes });
    if (!fitsWake([...gathered.map((each) => each.frame), frame], maxBytes, lineEndBytes)) break;
    gathered.push({ id: message.id, frame });
  }
  return gathered;
}

/**
 * The wake as it is made once committed: the gathered messages the board holds as still unread,
 * and how many more wait for the run, as counted before the commit. A board's refusal here does not
 * stop a committed wake being made: a message whose facts the board refuses to tell is taken as
 * unread.
 *
 * @returns {Generator<object, { ids: string[], text: string }, unknown>}
 */
function* committedWake({ member, gathered, waitingAfter }) {
  const unread = [];
  for (const each of gathered) if (yield* isUnreadAsFarAsKnown(member, each.id)) unread.push(each);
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
    *atLongestWait({ harness, session, holder, lastWake }) {
      const at = yield NOW;
      if (!(yield { ask: ASKS.commit, session, ids: [], at, follows: lastWake, holder })) return { ended: 'newer-receiver' };
      return { ended: 'renewed', exit: exitOf(harness, RENEWAL_NOTE) };
    },
  },
  command: {
    *wake({ harness, session, holder, wake, outcome }) {
      const { status } = yield { ask: ASKS.run, argv: handOverCommand(harness, { session, text: wake.text }) };
      if (status === 0) outcome.handedOver.push(...wake.ids);
      else yield* failedHandOver({ session, holder, wake, status, outcome });
      return undefined;
    },
    *atLongestWait() {
      return { ended: 'timeout' };
    },
  },
};

/** Reports a command hand-over that failed for each message it held, and releases them, so the run is handed them again. */
function* failedHandOver({ session, holder, wake, status, outcome }) {
  outcome.failed.push(...wake.ids.map((id) => ({ id, status })));
  yield { ask: ASKS.release, session, holder, ids: wake.ids };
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
 * Whether the message is unread (`isUnread`), as the member, its recipient, is shown its facts. A receiver
 * asks once its wake is committed: a message that is no longer unread never is again, and it leaves
 * what a run was handed only then, so a message seen unread whose hand-over went before this
 * receiver committed is seen no longer unread here. That keeps a run from being handed a message it has
 * read, or one returned to its sender, whatever order the board's own reads come in, which is why the
 * question cannot move before the commit.
 *
 * Where the board refuses to answer, the message is taken as unread, since leaving a committed message
 * out would strand it until the session's next run. Handing over one that is no longer unread costs
 * less: one already read is read a second time, which changes nothing, and one returned may be read for
 * the first time, a read that stands beside the return and is then the message's outcome. Any other
 * error is not the board's answer, such as a fault in the code, and is thrown.
 */
function* isUnreadAsFarAsKnown(member, id) {
  try {
    return isUnread(yield { ask: ASKS.facts, reader: member, id });
  } catch (error) {
    if (error instanceof BoardRefusal) return true;
    throw error;
  }
}
