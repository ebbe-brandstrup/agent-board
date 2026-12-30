import { BoardRefusal } from '../refusal.mjs';
import { needsItsOwnReceiver } from '../receiver/own-receiver.mjs';

/**
 * The moments a hook may ask at, which `reachDecision` accepts: a session's start, a turn's first model call and each
 * later one, and the end of a turn and of one that failed.
 */
export const REACH_TRIGGERS = Object.freeze(['session-start', 'first-model-call', 'later-model-call', 'turn-end', 'failed-turn-end']);

/**
 * The triggers the agent is asked at, by what its last receiver does (`lastReceiver`). A turn's end asks nothing where agy
 * has yet to tell the agent that the receiver ended, since agy begins a turn to tell it, whose first call asks. After a
 * turn that failed agy holds that notice until its user types, so its end asks.
 */
const ASKED_AT = Object.freeze({
  runs: [],
  'ended-untold': ['session-start', 'first-model-call', 'later-model-call', 'failed-turn-end'],
  none: REACH_TRIGGERS,
});

/** The triggers at which a turn ends, where the agent is sent back rather than told something beside its next model call. */
const AT_A_TURNS_END = Object.freeze(['turn-end', 'failed-turn-end']);

/**
 * The triggers whose request, made for the same cause, holds back one at each trigger. A session's start and a model call are held
 * back by any, so a call that a turn's end sent the agent back to carries that one alone. A turn's end is held back by a turn's
 * end's, so an agent that left a call's request undone is asked once more. The end of a turn that failed is held back
 * by its own kind's alone, as the call that carried any other may be the one that failed, so one failure is recovered from, and a
 * model that goes on failing is not sent back for ever.
 */
const HELD_BACK_BY = Object.freeze({
  'session-start': REACH_TRIGGERS,
  'first-model-call': REACH_TRIGGERS,
  'later-model-call': REACH_TRIGGERS,
  'turn-end': AT_A_TURNS_END,
  'failed-turn-end': ['failed-turn-end'],
});

/**
 * What an agy hook tells the agent of its conversation, and what the conversation's next hook is to be given as `kept`.
 *
 * The brief is for a session's start and a model call, once per run. A request for a receiver is made as `reachDecision` says.
 * What was kept in another agy process stands for nothing in this one, so a conversation taken up is told both anew. A look that
 * could not read its process is one of the process the looks around it read.
 *
 * @param {Kept | undefined} kept what the hook before it kept, undefined where none did
 * @param {object} facts
 * @param {ReachTrigger} facts.trigger which hook point asks
 * @param {OwnPresence} facts.presence
 * @param {{ conversation: string, harness?: import('../process-identity.mjs').HarnessProcess }} facts.here this conversation, and
 *   the agy process it runs in, undefined where it cannot be read
 * @param {{ task: string, runs: boolean } | undefined} facts.started the receiver its agent started last (`lastStarted`)
 * @param {number} facts.prompts how often the conversation was prompted (`timesPrompted`)
 * @param {string | null} [facts.attached] this conversation's receiver that attached last, from the conversation's own
 *   record (`attachedReceiverFile`); used when the member's record is about another conversation
 * @returns {{ briefs: boolean, asks: boolean, keeps: Kept }} whether to tell the agent its member, and whether to ask it to
 *   start its receiver; `keeps` is to be kept whether or not it is told anything
 * @throws {BoardRefusal} `bad-invocation` for an unknown `trigger`
 */
export function reachNow(kept, { trigger, presence, here, started, prompts, attached }) {
  const { task = null, runs = false } = started ?? {};
  const run = runOf(here);
  const { seen: before, briefed = false, told = {} } = isOfAnotherRun(kept, run) ? {} : kept ?? {};
  const armed = (presence.session === here.conversation ? presence.receiver?.toString() : undefined) ?? attached ?? before?.armed ?? null;
  const seen = seenNow(before, { run, task, armed });
  const now = { armed, prompts };
  const briefs = !AT_A_TURNS_END.includes(trigger) && !briefed;
  const asks = reachDecision({ presence, here, trigger, now, told, seen, runs }) === 'start';
  return { briefs, asks, keeps: { seen, briefed: briefed || briefs, told: asks ? { ...told, [trigger]: now } : told } };
}

/** Whether what was `kept` is of another agy process than `run`, both being known. */
function isOfAnotherRun(kept, run) {
  const keptRun = kept?.seen?.run ?? null;
  return keptRun !== null && run !== null && keptRun !== run;
}

/** The conversation in its agy process; null where that process cannot be read. */
function runOf({ conversation, harness }) {
  return harness === undefined ? null : `${conversation}@${harness.host}:${harness.pid}:${harness.startedAt}`;
}

/**
 * Whether a conversation is recorded as prompted at the given trigger, so that it is the last prompted of its agy process,
 * whose receiver serves the member first (`placeOf`).
 *
 * A conversation starts because its user typed its first prompt, as after `/new` and `/clear`, and one its user has gone
 * back to is prompted. The end of a background command begins a turn too, in a conversation its user may have left, so
 * that turn claims nothing.
 *
 * @param {{ trigger: ReachTrigger, begunByAPrompt: boolean }} input
 *   `begunByAPrompt` says whether the turn about to ask its model was begun by a prompt (`begunByAPrompt`)
 * @returns {boolean}
 */
export function countsAsPrompted({ trigger, begunByAPrompt }) {
  return trigger === 'session-start' || (trigger === 'first-model-call' && begunByAPrompt);
}

/**
 * What the hooks of a conversation have seen in one agy process, once one more has looked.
 *
 * The transcript names the receiver the agent started last, and the member's record (while it is about this conversation)
 * or the conversation's own attached-receiver record names the one of its receivers that attached last. `before`, the one attached while an earlier one was the last started, tells whether those are the same. The transcript also
 * outlives an agy process, and agy tells no end of a command an earlier process ran; `inherited`, the last started as this
 * process met the conversation, tells which one that is.
 *
 * @param {Seen | undefined} kept what the hook before it in this process kept, undefined where none did
 * @param {{ run: string | null, task: string | null, armed: string | null }} now `run`, the conversation in its agy
 *   process, null where that process cannot be read, which leaves the run kept as it is; the task of the receiver started
 *   last (`lastStarted`); and the conversation's receiver that attached last; each of the last two null where there is none
 * @returns {Seen}
 */
export function seenNow(kept, { run, task, armed }) {
  if (kept === undefined) return { run, inherited: task, task, armed, before: null };
  const seen = { ...kept, run: run ?? kept.run, armed };
  return task === kept.task ? seen : { ...seen, task, before: kept.armed };
}

/**
 * What the receiver a conversation's agent started last does, as far as agy and the member's record say.
 *
 * - `none`: the agent has none, as it started none in this agy process or was told that it ended.
 * - `ended-untold`: its end is on the record, and agy has yet to tell the agent.
 * - `runs`: nothing says that it ended. It is about to attach, stands by for another conversation, is late to
 *   renew its lease, or ended before it attached, which only agy tells.
 *
 * @param {{ presence: OwnPresence, here: { conversation: string }, seen: Seen, runs: boolean }} input `runs` as `lastStarted`
 *   gives it, false where the agent started none
 * @returns {'runs' | 'ended-untold' | 'none'}
 */
export function lastReceiver({ presence, here, seen, runs }) {
  if (!runs || seen.task === seen.inherited) return 'none';
  const endOnRecord = presence.session === here.conversation && presence.receiverEnded;
  return endOnRecord && seen.armed !== seen.before ? 'ended-untold' : 'runs';
}

/**
 * Whether an agy hook tells the agent to start its receiver at the given trigger.
 *
 * Only where this conversation needs a receiver of its own (`needsItsOwnReceiver`), as a fork, clear or `/new` starts a
 * new conversation in the same agy process while the old one's receiver runs on, and only at the moments `ASKED_AT` gives for
 * what its last receiver does. One that stands by for another conversation runs, and serves in its turn (`placeOf`): a
 * second one would end the first, whose end begins a turn.
 *
 * And once for one cause: only where each request in `told` that holds this trigger back (`HELD_BACK_BY`) was made with another
 * receiver of this conversation attached last, or a lower prompt count. So it asks again once one was attached since, or the
 * conversation was prompted since, by a person or by a message of the board: an agent that answers a message and leaves the
 * request beside it is asked again, once for that message. A receiver of another conversation is no such cause.
 *
 * @param {object} input
 * @param {OwnPresence} input.presence
 * @param {{ conversation: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.here
 *   this conversation, and the agy process it runs in, undefined where it cannot be read
 * @param {ReachTrigger} input.trigger which hook point asks
 * @param {Telling} input.now this conversation's receiver that attached last, and how often it was prompted (`timesPrompted`), as they stand
 * @param {Partial<Record<ReachTrigger, Telling>>} [input.told] the same, as they stood at the latest request each trigger made in
 *   this agy process
 * @param {Seen} input.seen what the conversation's hooks have seen, this one included (`seenNow`)
 * @param {boolean} input.runs whether agy has yet to say that the receiver started last ended (`lastStarted`), false where
 *   the agent started none
 * @returns {'start' | 'nothing'}
 * @throws {BoardRefusal} `bad-invocation` for an unknown `trigger`
 */
export function reachDecision({ presence, here, trigger, now, told = {}, seen, runs }) {
  if (!REACH_TRIGGERS.includes(trigger)) {
    throw new BoardRefusal('bad-invocation', `unknown reach trigger ${JSON.stringify(trigger)}; the triggers are ${REACH_TRIGGERS.join(', ')}`);
  }
  if (!needsItsOwnReceiver(presence, { session: here.conversation, harness: here.harness })) return 'nothing';
  if (!ASKED_AT[lastReceiver({ presence, here, seen, runs })].includes(trigger)) return 'nothing';
  return HELD_BACK_BY[trigger].every((made) => isAnotherCause(now, told[made])) ? 'start' : 'nothing';
}

function isAnotherCause(now, last) {
  if (last === undefined) return true;
  return now.armed !== last.armed || now.prompts > last.prompts;
}

/**
 * @typedef {'session-start' | 'first-model-call' | 'later-model-call' | 'turn-end' | 'failed-turn-end'} ReachTrigger
 *
 * @typedef {{ present: boolean, receiverAttached: boolean, receiverEnded: boolean, receiver?: import('../ids.mjs').BoardId, session?: string, harness?: import('../process-identity.mjs').HarnessProcess }} OwnPresence
 *   whether the member is present, whether its receiver is attached and whether that one's end is recorded, that receiver, and the session
 *   and harness process its record names, as the board's `ownPresence` reads them from one state of the member's own record
 *
 * @typedef {{ run: string | null, inherited: string | null, task: string | null, armed: string | null, before: string | null }} Seen
 *   the conversation in the agy process it was met in, null until that process could be read; the receiver task last started as that
 *   process met it; the task last started; the conversation's receiver that attached last, from the member's record while it is
 *   about this conversation or from the conversation's own record; and the same as last seen before `task` was the last started
 *
 * @typedef {{ armed: string | null, prompts: number }} Telling
 *   what a request for a receiver was made for: the conversation's receiver that attached last, and its prompts, as they stood
 *
 * @typedef {{ seen: Seen, briefed: boolean, told: Partial<Record<ReachTrigger, Telling>> }} Kept
 *   what the hooks of a conversation keep of one agy process: what they have seen; whether its agent was told its member; and the
 *   latest request for a receiver each trigger made
 */
