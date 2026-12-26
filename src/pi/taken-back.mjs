import { framedIds } from '../receiver/frame.mjs';
import { HARNESS_ROWS } from '../receiver/harness-rows.mjs';
import { shownText } from '../receiver/reads.mjs';
import { TURN_ENDS } from './steps.mjs';

/**
 * Which wakes pi took back from the conversation, and when they are handed again.
 *
 * pi sends a wake the extension gives it mid-turn as a follow-up, and Escape, which aborts the turn,
 * moves the follow-ups it still holds into the editor. A wake so taken back stays handed to the run
 * and unread, and its receivers pass it over. It is handed again once the user's next turn ends
 * answered: by then the user has sent what the editor held, which carries the wake into the
 * conversation, or sent something else. Not at the end of the aborted turn, which would start a turn
 * right after Escape, and not at the end of a turn a wake started, as the editor still holds the
 * wake then, and sending it would show the model the message twice.
 *
 * A wake is known by its message's id: the ids the extension sent, and those a user message carried
 * into the conversation. A wake sent and not entered by the end of a turn at which pi's queue is
 * empty was taken back. The board decides whether one is still unread when it is handed again: its
 * release is asked for at each turn of the user's that ends answered, and an id stays taken back until
 * it enters the conversation or `board-state` answers that it released it (`afterReleased`). An id on
 * its way into the conversation, sent again and not yet entered, is not asked for, so a release does
 * not hand a message twice.
 *
 * The extension is built anew at a `/reload`, which keeps the run, so the ids taken back are kept with
 * the session as a custom entry (`KEPT_ENTRY`), which pi never shows the model, each time they change,
 * and taken up again at a session start that keeps the run. A start of a new run takes none up, as
 * the board hands that run every unread message afresh.
 *
 * @typedef {Readonly<{ sent: ReadonlySet<string>, takenBack: ReadonlySet<string>, asked: ReadonlySet<string>, userStarted: boolean, aborted: boolean }>} TakenBack
 *   `sent` the wakes sent that have not entered the conversation; `takenBack` those taken back at an
 *   earlier turn's end; `asked` those whose release was asked for since they were last taken back;
 *   `userStarted` and `aborted` describe the present turn only, whether the user started it and whether
 *   its last answer was aborted, and are reset at every turn's end
 */

const PI = HARNESS_ROWS.pi;

/** The custom type of the session entry that keeps the ids taken back. */
export const KEPT_ENTRY = 'agent-board-taken-back';

/** @type {TakenBack} the extension's state before it sends a wake */
export const NOTHING_SENT = Object.freeze({ sent: Object.freeze(new Set()), takenBack: Object.freeze(new Set()), asked: Object.freeze(new Set()), userStarted: false, aborted: false });

/**
 * @param {TakenBack} state
 * @param {string[]} ids the ids of the messages a wake the extension sent carries
 * @returns {TakenBack}
 */
export function afterWakeSent(state, ids) {
  return frozen({ ...state, sent: new Set([...state.sent, ...ids]) });
}

/**
 * The state once `board-state` answered that it released `ids`: each whose release was asked for
 * since it was last taken back leaves the ids taken back. One taken back anew since the ask stays.
 *
 * @param {TakenBack} state
 * @param {string[]} ids
 * @returns {{ state: TakenBack, keep?: string[] }} `keep` as `afterPiEvent` gives it
 */
export function afterReleased(state, ids) {
  const done = ids.filter((id) => state.asked.has(id));
  const after = frozen({ ...state, takenBack: without(state.takenBack, done), asked: without(state.asked, done) });
  return keptIfChanged(state, { state: after });
}

/**
 * The state at a session's start: the ids taken back that the session's entries keep, where the start
 * keeps the run (its reason is none of pi's row's run starts), and none otherwise.
 *
 * @param {string | undefined} reason the reason pi's `session_start` gives
 * @param {{ type?: string, customType?: string, data?: { takenBack?: unknown } }[]} entries the session's branch, oldest first
 * @returns {TakenBack}
 */
export function atSessionStart(reason, entries) {
  if (PI.run.starts.includes(reason)) return NOTHING_SENT;
  const kept = entries.filter((entry) => entry?.type === 'custom' && entry.customType === KEPT_ENTRY).at(-1)?.data?.takenBack;
  const ids = Array.isArray(kept) ? kept.filter((id) => typeof id === 'string') : [];
  return frozen({ ...NOTHING_SENT, takenBack: new Set(ids) });
}

/**
 * The state once pi ran `name` with `event`, and the ids to hand again at a turn's end.
 *
 * @param {TakenBack} state
 * @param {{ name: string, event: object, pending?: boolean, entries?: () => object[] }} piEvent
 *   `pending` whether pi's queue holds a message as the turn ends; `entries` the session's branch,
 *   oldest first, asked for at its start (`atSessionStart`)
 * @returns {{ state: TakenBack, handAgain: string[], keep?: string[] }} `handAgain` empty but at the
 *   end of a turn the user started and whose last answer was not aborted; `keep` the ids taken back,
 *   to be kept with the session (`KEPT_ENTRY`), where they changed
 */
export function afterPiEvent(state, { name, event, pending = false, entries }) {
  const after = TURN_ENDS.has(name) ? atTurnEnd(state, pending) : { state: STEPS[name]?.(state, event, entries) ?? state, handAgain: [] };
  return keptIfChanged(state, after);
}

function keptIfChanged(before, after) {
  return sameIds(before.takenBack, after.state.takenBack) ? after : { ...after, keep: [...after.state.takenBack] };
}

function without(set, ids) {
  return new Set([...set].filter((id) => !ids.includes(id)));
}

function sameIds(before, after) {
  return before.size === after.size && [...before].every((id) => after.has(id));
}

const STEPS = {
  session_start: (_state, event, entries) => atSessionStart(event?.reason, entries?.() ?? []),
  input: (state, event) => (event?.source === 'interactive' ? frozen({ ...state, userStarted: true }) : state),
  message_start: (state, event) => (event?.message?.role === 'user' ? withEntered(state, framedIds(shownText(event.message)).map(String)) : state),
  message_end: (state, event) => (event?.message?.role === 'assistant' ? frozen({ ...state, aborted: event.message.stopReason === 'aborted' }) : state),
};

function withEntered(state, ids) {
  return frozen({ ...state, sent: without(state.sent, ids), takenBack: without(state.takenBack, ids), asked: without(state.asked, ids) });
}

function atTurnEnd(state, pending) {
  const theUsersTurnAnswered = state.userStarted && !state.aborted;
  const handAgain = theUsersTurnAnswered ? [...state.takenBack].filter((id) => !state.sent.has(id)) : [];
  const takenNow = pending ? [] : [...state.sent];
  const next = frozen({
    sent: pending ? state.sent : new Set(),
    takenBack: new Set([...state.takenBack, ...takenNow]),
    asked: new Set([...without(state.asked, takenNow), ...handAgain]),
    userStarted: false,
    aborted: false,
  });
  return { state: next, handAgain };
}

function frozen({ sent, takenBack, asked, userStarted, aborted }) {
  return Object.freeze({ sent: Object.freeze(new Set(sent)), takenBack: Object.freeze(new Set(takenBack)), asked: Object.freeze(new Set(asked)), userStarted, aborted });
}
