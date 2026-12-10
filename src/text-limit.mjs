import { BoardRefusal } from './refusal.mjs';

/** The largest message text the board takes, in UTF-8 bytes, on every adapter. */
export const MAX_TEXT_BYTES = 1024 * 1024;

/**
 * @param {string} text a message's text
 * @returns {string} the text itself, when its UTF-8 encoding is at most `MAX_TEXT_BYTES`
 * @throws {BoardRefusal} `too-large` for a longer text
 */
export function requireWithinLimit(text) {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_TEXT_BYTES) {
    throw new BoardRefusal('too-large', `a message's text is at most ${MAX_TEXT_BYTES} bytes, and this one is ${bytes}`);
  }
  return text;
}
