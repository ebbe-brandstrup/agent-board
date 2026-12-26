/**
 * The one refusal every part of the board throws. `code` is the stable, machine-readable reason
 * (`bad-member`, `bad-config`, …) that the `board` command prints as `refused`; the message is the
 * human-readable `why`; `details` are further fields the command prints beside them, such as the
 * `id` of a post whose request may be on the board.
 */
export class BoardRefusal extends Error {
  /**
   * @param {string} code
   * @param {string} why
   * @param {Record<string, string>} [details]
   */
  constructor(code, why, details = {}) {
    super(why);
    this.name = 'BoardRefusal';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

const OF_ONE_MESSAGE = new WeakSet();

/**
 * Marks a refusal as one of the message asked about, such as one sent to another member, rather than
 * of the member, its credential or the board, which would refuse every message alike. The part that
 * judges the request says so as it makes the refusal, since the two can share a code: `not-granted`
 * is both. A board that records the refusal records the mark with it, and what reads it back marks
 * it as recorded, judging nothing again. The mark is for the board's own parts and is not printed.
 *
 * @param {BoardRefusal} refusal
 * @returns {BoardRefusal} the same refusal
 */
export function ofOneMessage(refusal) {
  OF_ONE_MESSAGE.add(refusal);
  return refusal;
}

const RECORDED = new WeakSet();

/**
 * The refusal a board recorded, marked as its maker marked it: the one way any board's record or view
 * of a refusal is read back as a refusal.
 *
 * @param {{ code: string, why: string, ofOneMessage: boolean }} recorded
 * @returns {BoardRefusal}
 */
export function recordedRefusal({ code, why, ofOneMessage: isOfTheMessage }) {
  const refusal = new BoardRefusal(code, why);
  RECORDED.add(refusal);
  return isOfTheMessage ? ofOneMessage(refusal) : refusal;
}

/**
 * @returns {boolean} whether `error` is a refusal the board recorded, so its answer to that request whenever it is
 *   asked, rather than one met on the way to asking. A refusal's code alone cannot say which: `board-failed` is both
 */
export function isRecorded(error) {
  return RECORDED.has(error);
}

/** @returns {boolean} whether `error` is a refusal its maker marked with `ofOneMessage` */
export function isOfOneMessage(error) {
  return OF_ONE_MESSAGE.has(error);
}
