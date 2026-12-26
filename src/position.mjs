import { BoardRefusal } from './refusal.mjs';

/**
 * Where a reader has got to in the board's records: for each source it reads, the place of the
 * last record it was given, a source being one stream of records in the board's own order, such as
 * the posts one member sent. A source it has not read from is at its start, place 0. A source the
 * reader does not read for a while, because a grant was narrowed or a grants table refused, keeps
 * its place, so the reader reads on from there once it reads that source again.
 *
 * Places mean nothing on any other board, so a position that has any names the board that gave them, and
 * no board of another name takes it. An older copy of a board, put back in its place, has the board's name
 * and gives the same places to other records. So a position also carries a witness, what the board says of
 * the records it gave that an older copy does not hold, and the board refuses one its records do not bear
 * out (`givenBeforeAnOlderCopy`). Its text is the board's to give and take back; a reader keeps it as it is.
 */
export class Position {
  #board;
  #places;
  #witness;

  /** Not for callers: a position is made by `parse` or `movedTo`. */
  constructor(board, places, witness) {
    this.#board = board;
    this.#places = places;
    this.#witness = Object.freeze({ ...witness });
    Object.freeze(this);
  }

  /**
   * @param {string | undefined} text a position's text, or undefined for the board's start
   * @param {string | undefined} board what tells the board that reads it from every one made apart from it,
   *   a copy of the board sharing it; undefined for one that nothing is recorded on yet
   * @returns {Position} the position on `board`, its witness for the caller to check where it has any place
   * @throws {BoardRefusal} `bad-position` for text that is no position's (`toString`), and for a position
   *   with a place that names another board
   */
  static parse(text, board) {
    if (text === undefined) return new Position(board, new Map(), {});
    let plain;
    try {
      plain = JSON.parse(text);
    } catch {
      throw notAPosition(text);
    }
    if (![plain, plain?.places, plain?.witness].every(isPlain) || !['string', 'undefined'].includes(typeof plain.board)) throw notAPosition(text);
    const places = Object.entries(plain.places);
    if (!places.every(([, place]) => Number.isSafeInteger(place) && place >= 0)) throw notAPosition(text);
    if (places.length > 0 && (board === undefined || plain.board !== board)) throw new BoardRefusal('bad-position', 'another board gave this position, or an earlier one at the same place');
    return new Position(board, new Map(places), plain.witness);
  }

  /** @param {string} source @returns {number} the place of the last record given from `source`, 0 for none */
  of(source) {
    return this.#places.get(source) ?? 0;
  }

  /** @returns {boolean} whether no source has given a record, so the position has no place and no witness to check */
  get isTheStart() {
    return this.#places.size === 0;
  }

  /** @returns {Readonly<Record<string, unknown>>} what `movedTo` was given as it moved, as JSON keeps it; empty for the board's start */
  get witness() {
    return this.#witness;
  }

  /**
   * @param {Map<string, number>} moved the new place of each source that gave records
   * @param {Record<string, unknown>} witness what tells the board, as it gave them, from an older copy of
   *   it, as plain values; each kind of board has its own
   * @returns {Position} this position with those sources moved on and every other where it was, and each part
   *   of `witness` in place of the one of its name; the same position where no source moved
   */
  movedTo(moved, witness) {
    if (moved.size === 0) return this;
    return new Position(this.#board, new Map([...this.#places, ...moved]), { ...this.#witness, ...witness });
  }

  /** @returns {string} the text `parse` reads back, its sources in order */
  toString() {
    return JSON.stringify({ board: this.#board, places: Object.fromEntries([...this.#places].sort(([a], [b]) => (a < b ? -1 : 1))), witness: this.#witness });
  }
}

/** @returns {BoardRefusal} `bad-position`, for a position whose witness the board's records do not bear out */
export function givenBeforeAnOlderCopy() {
  return new BoardRefusal('bad-position', 'the board that gave this position has since been replaced by an older copy of it, which does not hold all that was read there');
}

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function notAPosition(text) {
  return new BoardRefusal('bad-position', `${JSON.stringify(text)} is not a position this board's records gave`);
}
