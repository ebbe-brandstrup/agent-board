import { settles } from './kept-reads.mjs';

/**
 * The read step every door and every receiver runs, as one walk of asks answered by values
 * (`answeredWalk`), so its order, its deadline and its outcome are one rule wherever it runs:
 *
 * 1. The ids the session's model was shown are kept, before anything waits on the board.
 * 2. Once they are kept, the row's read source is told (a transcript's cursor moves).
 * 3. The ids kept by earlier steps are read.
 * 4. Where the door records the turn its event means, it does, by the deadline.
 * 5. Every id shown or kept is asked for, one at a time, each by the deadline. None is asked once it
 *    has come.
 * 6. The ids the board answered about their message are let go, then every read kept too long.
 *
 * A failure of one ask stops no other: an id that could not be kept is still asked for, and one
 * the board did not answer stays kept. The step ends by `until` however many ids are kept, since
 * each ask that waits on the board is given up on at `until` and answered so.
 */
export const READ_ASKS = Object.freeze({
  time: 'time',
  keep: 'keep',
  told: 'told',
  held: 'held',
  turn: 'turn',
  mark: 'mark',
  letGo: 'let-go',
  letGoStale: 'let-go-stale',
});

/** What an id the deadline came before was answered: it was not asked, and stays kept. */
export const NOT_ASKED = 'the deadline came before it was asked for';

/** What an ask given up on at the deadline was answered: it may still be decided, and stays kept. */
export const GIVEN_UP = 'the board did not answer by the deadline';

/** What an id whose earlier ask still waits on the board is answered: it is not asked twice at once, and stays kept. */
export const STILL_ASKED = 'an earlier ask of it still waits on the board';

/**
 * The read step as a walk. Each ask is answered by the value passed back to `next`:
 * - `{ ask: READ_ASKS.time }`: the time, in milliseconds.
 * - `{ ask: READ_ASKS.keep, ids }`: `{}` once the ids are kept; `{ failed }` where they could not be.
 * - `{ ask: READ_ASKS.told }`: anything, once the row's read source is told the ids are kept.
 * - `{ ask: READ_ASKS.held }`: `{ ids }`, the ids kept by earlier steps; `{ failed }` where they cannot be read.
 * - `{ ask: READ_ASKS.turn, until }`: `{}` once the turn is recorded; `{ turnFailed }` where it was
 *   not, and `gaveUp` beside it where it was given up on at `until`.
 * - `{ ask: READ_ASKS.mark, id, until }`: what asking for the read came to (`ReadAnswer`), given up
 *   on at `until` as `{ id, unanswered: GIVEN_UP, gaveUp: true }`.
 * - `{ ask: READ_ASKS.letGo, ids }` and `{ ask: READ_ASKS.letGoStale }`: anything, once done.
 *
 * @param {{ shown: string[], until?: number, recordsTurn?: boolean, stillAsked?: string[] }} input the ids the model was
 *   shown; the deadline, in milliseconds since the epoch, which every step has; whether the door records the turn its event means; and the
 *   ids an earlier step's ask of still waits on the board, which are not asked again, so asks given up
 *   on do not pile up while the board cannot be reached
 * @returns {Generator<object, ReturnType<typeof readStepOutcome>, unknown>}
 * @throws {RangeError} for an `until` that is no finite time
 */
export function* readStep({ shown, until, recordsTurn = false, stillAsked = [] }) {
  if (!Number.isFinite(until)) throw new RangeError(`a read step ends by a time, not ${until}`);
  const keeping = yield { ask: READ_ASKS.keep, ids: shown };
  if (keeping.failed === undefined) yield { ask: READ_ASKS.told };
  const held = yield { ask: READ_ASKS.held };
  const turn = recordsTurn ? yield { ask: READ_ASKS.turn, until } : {};
  const answers = [];
  for (const id of new Set([...shown, ...(held.ids ?? [])])) {
    answers.push(stillAsked.includes(id) ? { id, unanswered: STILL_ASKED } : yield* askedBy(id, until));
  }
  const settled = answers.filter(settles).map(({ id }) => id);
  if (keeping.failed !== undefined && shown.every((id) => settled.includes(id))) yield { ask: READ_ASKS.told };
  yield { ask: READ_ASKS.letGo, ids: settled };
  yield { ask: READ_ASKS.letGoStale };
  return readStepOutcome({ answers, keptIds: [...(keeping.failed === undefined ? shown : []), ...(held.ids ?? [])], keeping, held, turn });
}

/** The answer to the ask of `id`, or that it was not asked, where the deadline has come. */
function* askedBy(id, until) {
  const now = yield { ask: READ_ASKS.time };
  return now >= until ? { id, unanswered: NOT_ASKED } : yield { ask: READ_ASKS.mark, id, until };
}

/**
 * What a read step comes to, from its answers.
 *
 * @param {{ answers: import('./kept-reads.mjs').ReadAnswer[], keptIds: string[], keeping: { failed?: string }, held: { failed?: string }, turn: { turnFailed?: string, gaveUp?: boolean } }} step
 * @returns {{ read: string[], queued: string[], refused: { id: string, refused: string }[], kept: string[], readFailed?: string, turnFailed?: string, refusal?: { code: string, message: string }, gaveUp?: true }}
 *   the ids recorded, those held for the forwarder, each refused for its message, and those kept to
 *   be asked for again; why the first that was not settled was not, or why the reads could not be
 *   kept; why the turn was not recorded; the first refusal of the board rather than of one message,
 *   for the door to tell in its harness's shape; and whether an ask was given up on while it still
 *   waited, so the door's process may end without waiting for it
 */
export function readStepOutcome({ answers, keptIds, keeping, held, turn }) {
  const outcome = { read: [], queued: [], refused: [], kept: [] };
  const kept = new Set(keptIds);
  const unsettled = [];
  for (const answer of answers) {
    if ('answered' in answer) outcome[answer.answered].push(answer.id);
    else if (settles(answer)) outcome.refused.push({ id: answer.id, refused: answer.refused });
    else unsettled.push(answer);
  }
  outcome.kept = unsettled.map(({ id }) => id).filter((id) => kept.has(id));
  const why = keepingFailure(keeping, held) ?? unsettled.map(whyNotSettled)[0];
  const refusal = unsettled.find((answer) => 'refused' in answer);
  const gaveUp = turn.gaveUp === true || answers.some((answer) => answer.gaveUp === true);
  return {
    ...outcome,
    ...(why === undefined ? {} : { readFailed: why }),
    ...(turn.turnFailed === undefined ? {} : { turnFailed: turn.turnFailed }),
    ...(refusal === undefined ? {} : { refusal: { code: refusal.refused, message: refusal.message } }),
    ...(gaveUp ? { gaveUp: true } : {}),
  };
}

/**
 * What a door tells its user of a read step that left a read unwritten: why, as `readFailed` says,
 * whatever the cause, a refusal of the board's included, and that the reads it concerned are kept
 * where they are; undefined where every read was answered.
 *
 * @param {{ readFailed?: string, kept: string[] }} outcome as `readStepOutcome` gives it
 * @returns {string | undefined}
 */
export function whyNotRead({ readFailed, kept }) {
  if (readFailed === undefined) return undefined;
  return kept.length === 0 ? `a read was not written: ${readFailed}` : `${kept.length === 1 ? 'a read was' : 'reads were'} not written: ${readFailed}; ${kept.join(', ')} kept on this machine, and asked for again at the member's next read step here`;
}

function keepingFailure(keeping, held) {
  if (keeping.failed !== undefined) return `the reads shown could not be kept on this machine, so one the board did not answer now is not asked for again: ${keeping.failed}`;
  if (held.failed !== undefined) return `the reads kept on this machine could not be read: ${held.failed}`;
  return undefined;
}

function whyNotSettled(answer) {
  if ('refused' in answer) return `${answer.refused}: ${answer.message}`;
  return answer.failed ?? answer.unanswered;
}
