import { BoardRefusal } from './refusal.mjs';

/**
 * Where a reader has got to in the board's records: for each source it reads, the place of the
 * last record it was given, a source being one stream of records in the board's own order, such as
 * the posts one member sent. A source it has not read from is at its start, place 0. Its text is
 * the board's to give and take back; a reader keeps it as it is.
 */
export class Position {
  #places;

  /** Not for callers: a position is made by `parse` or `movedTo`. */
  constructor(places) {
    this.#places = places;
    Object.freeze(this);
  }

  /**
   * @param {string | undefined} text a position's text, or undefined for the board's start
   * @returns {Position}
   * @throws {BoardRefusal} `bad-position` for text that is not a position's: a JSON object whose
   *   every value is a whole number from 0
   */
  static parse(text) {
    if (text === undefined) return new Position(new Map());
    let plain;
    try {
      plain = JSON.parse(text);
    } catch {
      throw notAPosition(text);
    }
    if (plain === null || typeof plain !== 'object' || Array.isArray(plain)) throw notAPosition(text);
    const places = Object.entries(plain);
    if (!places.every(([, place]) => Number.isSafeInteger(place) && place >= 0)) throw notAPosition(text);
    return new Position(new Map(places));
  }

  /** @param {string} source @returns {number} the place of the last record given from `source`, 0 for none */
  of(source) {
    return this.#places.get(source) ?? 0;
  }

  /**
   * @param {Map<string, number>} moved the new place of each source that gave records
   * @param {string[]} sources the sources the reader reads now; any other is left out
   * @returns {Position}
   */
  movedTo(moved, sources) {
    return new Position(new Map(sources.map((source) => [source, moved.get(source) ?? this.of(source)]).filter(([, place]) => place > 0)));
  }

  /** @param {string[]} sources @returns {string[]} the sources this position has read from that are not among `sources` */
  beyond(sources) {
    return [...this.#places.keys()].filter((source) => !sources.includes(source));
  }

  /**
   * @param {string[]} sources the sources the reader reads now
   * @throws {BoardRefusal} `bad-position` where the position has read from a source not among them:
   *   what it gave from there is no longer the reader's to read
   */
  refuseBeyond(sources) {
    const beyond = this.beyond(sources);
    if (beyond.length > 0) throw new BoardRefusal('bad-position', `the position has read ${beyond.join(', ')}, which the reader may no longer read`);
  }

  /** @returns {string} the text `parse` reads back, its sources in order */
  toString() {
    return JSON.stringify(Object.fromEntries([...this.#places].sort(([a], [b]) => (a < b ? -1 : 1))));
  }
}

function notAPosition(text) {
  return new BoardRefusal('bad-position', `${JSON.stringify(text)} is not a position this board's records gave`);
}
