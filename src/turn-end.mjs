import { framedMessages, RENEWAL_NOTE, withoutFrames } from './receiver/frame.mjs';
import { isAThreadOfTheBoard, startOf, textKey, withTurnFiled } from './turn-record.mjs';

/**
 * What the end of a session's turn makes of its member's turn record. A harness's own record says
 * which turns the session had, which prompts were in each, which of those a person typed and how
 * each turn ended (`HarnessTurn`); this reads nothing else of the harness, so it is one rule for all.
 *
 * A turn is filed once its harness has recorded its end, whichever event the reading comes with. So an
 * end another hook refused files nothing, and a turn whose end no event tells, as one its user
 * interrupts, is filed as a turn of its own at the member's next event.
 *
 * @typedef {object} HarnessTurn
 * @property {string} id as its harness names the turn, or as its reader does where the harness has no name for it
 * @property {{ text: string, typed: boolean }[]} prompts what the model was given in the turn, oldest first, and whether
 *   the harness records that a person typed it
 * @property {string | undefined} reply the last text the agent ended with
 * @property {'whole' | 'cut' | undefined} ended `whole` where the agent ended the turn, `cut` where it
 *   was interrupted, failed or was left behind, so has no closing reply; undefined while it goes on
 */

/**
 * @param {import('./turn-record.mjs').TurnRecord} record
 * @param {HarnessTurn[]} turns the turns of one session, oldest first
 * @param {{ current: string, begun?: readonly string[] }} seen the turn the event is of, and those this machine saw begin that no record is known to have filed
 * @returns {HarnessTurn[]} those to file now: the ended ones after the last the record has filed. Where it has filed none of
 *   this session, they start at the first turn this machine saw begin or the record holds a prompt of, or at the event's, since those before
 *   it came before the member kept a turn record of the session.
 */
export function turnsToFile(record, turns, { current, begun = [] }) {
  const lastFiled = turns.findLastIndex(({ id }) => record.filed.includes(id));
  const known = new Set([...record.prompts.map(({ turn }) => turn), ...begun, current]);
  const first = lastFiled === -1 ? turns.findIndex(({ id }) => known.has(id)) : lastFiled + 1;
  return first === -1 ? [] : turns.slice(first).filter(({ ended }) => ended !== undefined);
}

/**
 * @param {HarnessTurn} turn
 * @param {import('./member-id.mjs').MemberId} owner
 * @returns {import('./ids.mjs').BoardId[]} the owner's messages handed over in the turn, whose texts and answers `withEndedTurn` needs
 */
export function messagesToRead(turn, owner) {
  return handedOver(turn).filter(isFrom(owner)).map(({ id }) => id);
}

/**
 * @param {import('./turn-record.mjs').TurnRecord} record
 * @returns {string[]} the threads the agent named that may be on the board, whose latest message from the owner `withEndedTurn` needs
 */
export function threadsToRead(record) {
  const named = new Set([...record.said.reply, ...Object.values(record.said.messages)]);
  return [...named].filter((ask) => isAThreadOfTheBoard(record, ask) || record.asks.some(({ thread }) => thread === ask));
}

/**
 * @param {import('./turn-record.mjs').TurnRecord} record
 * @param {HarnessTurn} turn
 * @returns {number} how many ids `withEndedTurn` may need: one for each prompt, and one for the reply in each ask it may go to
 */
export function idsNeeded(record, turn) {
  return 2 * turn.prompts.length + handedOver(turn).length + record.said.reply.length + 1;
}

/**
 * The record once the turn is filed (`withTurnFiled`). A typed prompt takes the id the record holds
 * for its text, the one that came in this turn first, and otherwise the oldest; one no event told of
 * takes a new id. Where a prompt holds messages of the board, those are the board's, and only the
 * words beside them are the owner's.
 *
 * @param {import('./turn-record.mjs').TurnRecord} record
 * @param {HarnessTurn} turn an ended turn
 * @param {object} known
 * @param {import('./member-id.mjs').MemberId} known.owner
 * @param {string[]} known.ids `idsNeeded` new ids
 * @param {Record<string, { text: string, answered: boolean }>} known.messages each message of `messagesToRead` the board
 *   sent the member: its text, and whether the board holds the member's own reply to it. Any other was not handed over, as one pasted from another session
 * @param {Record<string, string>} known.latest the owner's latest message in each thread of `threadsToRead` that has one
 * @returns {import('./turn-record.mjs').TurnRecord}
 */
export function withEndedTurn(record, turn, { owner, ids, messages, latest }) {
  const given = promptsTaken(record, turn, ids);
  const asked = given.flatMap((prompt) => [
    ...framedMessages(prompt.text).filter(isFrom(owner)).filter(({ id }) => Object.hasOwn(messages, id.toString())).map((message) => asHanded(message, messages)),
    ...(prompt.typed && isWords(prompt.text) ? [{ id: prompt.id, text: withoutFrames(prompt.text) }] : []),
  ]);
  return withTurnFiled(record, {
    turn: turn.id,
    taken: given.map(({ id }) => id),
    asked,
    othersHandedOver: handedOver(turn).some((message) => !isFrom(owner)(message)),
    latest,
    reply: turn.ended === 'whole' && !onlyRenews(turn) ? { text: turn.reply ?? '', ids: ids.slice(turn.prompts.length) } : undefined,
  });
}

/** The turn's prompts, each with the id its post takes. */
function promptsTaken(record, turn, ids) {
  const left = [...record.prompts.filter((prompt) => prompt.turn === turn.id), ...record.prompts.filter((prompt) => prompt.turn !== turn.id)];
  return turn.prompts.map(({ text, typed }, index) => {
    const match = left.findIndex((prompt) => prompt.text === textKey(text));
    return { text, typed, id: match === -1 ? ids[index] : left.splice(match, 1)[0].id };
  });
}

function handedOver({ prompts }) {
  return prompts.flatMap(({ text }) => framedMessages(text));
}

/** Whether a turn was begun by a wake that only renews the board's receiver, which leaves nothing to reply to. */
function onlyRenews(turn) {
  return turn.prompts.length > 0 && turn.prompts.every(({ text, typed }) => !typed && text.includes(RENEWAL_NOTE)) && handedOver(turn).length === 0;
}

function isWords(text) {
  return withoutFrames(text) !== '';
}

const isFrom = (member) => ({ from }) => from !== undefined && from.equals(member);

function asHanded({ id, thread }, messages) {
  const { text, answered } = messages[id.toString()];
  return { id: id.toString(), thread: thread.toString(), line: startOf(text), answered };
}
