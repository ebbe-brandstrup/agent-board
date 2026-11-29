import { BoardId } from '../ids.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';

const ARMED = { receiver: 'text' };
const REFUSAL = { code: 'bad-record', what: "a member's armed receiver" };

/** @param {BoardId} receiver @returns {string} the text of a member's armed-receiver file */
export function serialiseArmedReceiver(receiver) {
  return JSON.stringify({ receiver: receiver.toString() });
}

/**
 * @param {string} text an armed-receiver file's text
 * @returns {BoardId} the receiver it names
 * @throws {BoardRefusal} `bad-record` for text that is not what `serialiseArmedReceiver` writes
 */
export function parseArmedReceiver(text) {
  let plain;
  try {
    plain = JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a member's armed receiver is JSON: ${error.message}`);
  }
  return BoardId.parse(shaped(plain, ARMED, REFUSAL).receiver);
}
