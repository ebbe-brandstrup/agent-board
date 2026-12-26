import { BoardRefusal } from '../refusal.mjs';

/**
 * How a board's forwarder meets what its board holds and cannot read, and what it fails at: as a
 * value, said on its output, so that nothing held ends it. Every board's forwarder reads its record
 * through this.
 *
 * @typedef {(at: string, error: unknown) => void} SayFault told each thing that could not be read or
 *   done, by where the board holds it, with what was thrown
 */

/**
 * Reads something the board holds, giving whatever reading it throws as a value, and saying it: what
 * is held may be anything, so a reading may fail in a way nobody foresaw.
 *
 * @template T
 * @param {string} at where the board holds it
 * @param {() => T} read refuses, as a `BoardRefusal`, what is not in its form; anything else it throws is a fault of its own
 * @param {SayFault} sayFault
 * @returns {{ value: T } | { error: unknown }}
 */
export function readOr(at, read, sayFault) {
  try {
    return { value: read() };
  } catch (error) {
    sayFault(at, error);
    return { error };
  }
}

/**
 * What a decision is given of something the forwarder read as `readOr` does.
 *
 * @template T
 * @param {{ value: T } | { error: unknown }} read
 * @param {() => BoardRefusal} refusal what a member is told of a record that cannot be read, in place of its reader's words, which may quote it
 * @returns {T}
 * @throws the refusal, or a fault of the board's own code as it is
 */
export function givenOr({ value, error }, refusal) {
  if (error === undefined) return value;
  throw error instanceof BoardRefusal ? refusal() : error;
}

/**
 * Says what a forwarder could not read or failed at on its output, each once however often it is met.
 * What tells the two apart is what was thrown: the board's readers refuse what is not in its form, as
 * a `BoardRefusal`, so that is a record that cannot be read, `{ unreadable: { record, why } }`, in the
 * reader's words. A board that did not answer (`isUnanswered`) says nothing of any record, so that is
 * what the forwarder failed at, `{ failed: { at, why } }`; and so is anything else, a fault of the
 * forwarder's own code whatever it was reading, with where in the code it arose.
 *
 * @param {(value: unknown) => void} emit
 * @returns {SayFault}
 */
export function sayingOnce(emit) {
  const said = new Set();
  return (at, error) => {
    const why = error instanceof BoardRefusal ? error.message : error?.stack ?? String(error);
    const line = error instanceof BoardRefusal && !isUnanswered(error) ? { unreadable: { record: at, why } } : { failed: { at, why } };
    const text = JSON.stringify(line);
    if (said.has(text)) return;
    said.add(text);
    emit(line);
  };
}

/** @returns {boolean} whether what was thrown says that the board's server did not answer, which tells nothing of what it holds */
export function isUnanswered(error) {
  return error instanceof BoardRefusal && error.code === 'no-board';
}
