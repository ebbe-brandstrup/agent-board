import { BoardRefusal } from './refusal.mjs';

/**
 * Where a reader has got to in the board's records: for each source it reads, the place of the
 * last record it was given, a source being one stream of records in the board's own order, such as
 * the posts one member sent. A source it has not read from is at its start, place 0. A source the
 * reader does not read for a while, because a grant was narrowed or a grants table refused, keeps
 * its place, so the reader reads on from there once it reads that source again.
 *
 * Places mean nothing on any other board, so a position that has any names the board that gave them, and
 * no other takes it. Its text is the board's to give and take back; a reader keeps it as it is.
 */
export class Position {
  #board;
  #places;

  /** Not for callers: a position is made by `parse` or `movedTo`. */
  constructor(board, places) {
    this.#board = board;
    this.#places = places;
    Object.freeze(this);
  }

  /**
   * @param {string | undefined} text a position's text, or undefined for the board's start
   * @param {string | undefined} board what tells the board that reads it from every other; undefined
   *   for one that nothing is recorded on yet
   * @returns {Position} the position on `board`
   * @throws {BoardRefusal} `bad-position` for text that is no position's (`toString`), and for a position
   *   with a place that `board` did not give
   */
  static parse(text, board) {
    if (text === undefined) return new Position(board, new Map());
    let plain;
    try {
      plain = JSON.parse(text);
    } catch {
      throw notAPosition(text);
    }
    if (!isPlain(plain) || !isPlain(plain.places) || !['string', 'undefined'].includes(typeof plain.board)) throw notAPosition(text);
    const places = Object.entries(plain.places);
    if (!places.every(([, place]) => Number.isSafeInteger(place) && place >= 0)) throw notAPosition(text);
    if (places.length > 0 && (board === undefined || plain.board !== board)) throw new BoardRefusal('bad-position', 'another board gave this position, or an earlier one at the same place');
    return new Position(board, new Map(places));
  }

  /** @param {string} source @returns {number} the place of the last record given from `source`, 0 for none */
  of(source) {
    return this.#places.get(source) ?? 0;
  }

  /**
   * @param {Map<string, number>} moved the new place of each source that gave records
   * @returns {Position} this position with those sources moved on, and every other where it was
   */
  movedTo(moved) {
    return new Position(this.#board, new Map([...this.#places, ...moved].filter(([, place]) => place > 0)));
  }

  /** @returns {string} the text `parse` reads back, its sources in order */
  toString() {
    return JSON.stringify({ board: this.#board, places: Object.fromEntries([...this.#places].sort(([a], [b]) => (a < b ? -1 : 1))) });
  }
}

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function notAPosition(text) {
  return new BoardRefusal('bad-position', `${JSON.stringify(text)} is not a position this board's records gave`);
}
