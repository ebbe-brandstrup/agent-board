import { BoardId, ULID_SOURCE } from '../ids.mjs';
import { MEMBER_ID_SOURCE, MemberId } from '../member-id.mjs';
import { isStandIn } from '../unreadable.mjs';

/**
 * What a header says of its sender for each way the board verifies one (`VERIFIED_BY`), so a frame
 * vouches for no more than the board enforced for that post. A message reaches a frame only from a
 * post record, which refuses any other value.
 */
const VOUCHED = Object.freeze({
  'os-user': 'verified by the board by its operating-system user',
  credential: 'verified by the board by its credential',
  'grants-alone': 'not verified, taken by the board on the grants alone',
  recorded: 'not verified, recorded by the member whose session it was typed into',
});

/** What a header says after the message's id where the message cannot be read. */
const UNREADABLE = 'cannot be read';

/** A string as JSON writes it, and an object with a field: neither can be begun by a text inside another string, whose quotes JSON escapes. */
const JSON_STRING = '"(?:[^"\\\\]|\\\\.)*"';
const JSON_FIELDS = '\\{"[a-z][^\\n]*\\}';
const JSON_LIST = '\\["[^\\n]*"\\]';
const CARRIED = `(?:, project ${JSON_STRING})?(?:, effort ${JSON_STRING})?(?:, its sender's fields ${JSON_FIELDS})?(?:, attachments ${JSON_LIST})?`;

const HEADER = new RegExp(`Message (?<id>${ULID_SOURCE}) (?:on thread (?<thread>${ULID_SOURCE}) from (?<from>${MEMBER_ID_SOURCE}), (?:${Object.values(VOUCHED).join('|')})${CARRIED}, \\d+ characters follow|${UNREADABLE}):\\n`, 'g');

/** The most digits a body's length is written with, for sizing a bounded frame before its body is known. */
const LENGTH_DIGITS = 7;

/** What begins each line of a message's text in its frame, marking it as the sender's. */
const SENDERS_LINE = '| ';

/** What a post may carry that a frame of part of it leaves out, since each may be larger than any bound, and what the frame calls it. */
const LEFT_OUT_IN_PART = Object.freeze({ fields: "its sender's fields", attachments: 'its attachments' });

/** What stands between two frames of one wake. */
const BETWEEN_FRAMES = '\n\n';

/** Every sequence a reader of the session may break a line at: Unicode's line terminators, a vertical tab and a form feed. */
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029\u0085\v\f]/g;

/**
 * The text a receiver hands into a session for one message: a header naming the message, its
 * thread, the sender the board enforced, what the board verified that sender by, the project and effort
 * the grants place the post under, the fields its sender gave it and the path of each file sent with
 * it as `reader` sees it, both as JSON, and how many
 * characters of body follow; the body; and a
 * line `End of message <id>.` closing it. The body is the message's text with `| ` before each of
 * its lines, or, where the whole frame would be more than `maxBytes` bytes as its harness carries them, as much of the
 * start of that as fits, then the board's own line saying how long the whole text is and the
 * `board show` command that reads it as `reader`. Such a frame leaves its sender's fields and its attachments out of the
 * header, and that line says so, since either may take more than the bound by itself.
 *
 * Every line of the sender's text is marked, wherever a reader may break it, so none of it stands
 * where a header or a closing line stands, for a reader of the session as for `framedIds`.
 *
 * A message the board cannot read is framed with the board's own words on why, unmarked, so the
 * session is told which message it was and marks it read as any other.
 *
 * @param {{ id: BoardId, thread: BoardId, from: MemberId, text: string, verifiedBy: string,
 *   project?: string, effort?: string, fields?: object, attachments?: readonly string[] } | { id: BoardId, unreadable: string }} message as the board gives it
 * @param {{ reader: MemberId, maxBytes?: number, lineEndBytes?: number }} handOver the member it is
 *   handed to, the most its harness row's mechanism carries and how many bytes the harness carries a
 *   line end in, as `carriedBytes` counts
 * @returns {string}
 */
export function framed(message, { reader, maxBytes = Infinity, lineEndBytes = 1 }) {
  if (isStandIn(message)) return `Message ${message.id} ${UNREADABLE}:\n${message.unreadable}${closingLine(message.id)}`;
  const whole = frameOf(message, sendersLines(message.text));
  if (carriedBytes(whole, lineEndBytes) <= maxBytes) return whole;
  const pointer = `\n[The message goes on: its whole text is ${message.text.length} characters${leftOutOf(message)}; read it with: board show ${message.id} --as ${reader}]`;
  const inPart = { ...message, ...Object.fromEntries(Object.keys(LEFT_OUT_IN_PART).map((name) => [name, undefined])) };
  const fixed = carriedBytes(frameOf(inPart, pointer, '9'.repeat(LENGTH_DIGITS)), lineEndBytes);
  return frameOf(inPart, `${startWithin(sendersLines(message.text), maxBytes - fixed, lineEndBytes)}${pointer}`);
}

/**
 * @param {string} text
 * @param {number} lineEndBytes how many bytes the harness carries each `\n` in: two for a harness
 *   whose terminal writes it as `\r\n`
 * @returns {number} the bytes of `text` as the harness carries it, in UTF-8
 */
export function carriedBytes(text, lineEndBytes) {
  const lineEnds = text.split('\n').length - 1;
  return Buffer.byteLength(text) + lineEnds * (lineEndBytes - 1);
}

/**
 * The text of one wake: the frames of the messages it hands over, oldest first, a blank line between
 * two, and, where more messages wait that it does not hold, the board's own line saying how many.
 * That line is unmarked, as a header is, so no line of a message's text can stand where it stands.
 *
 * @param {string[]} frames each as `framed` made it, at least one
 * @param {number} waiting how many more unread messages wait for the session
 * @returns {string}
 */
export function wakeText(frames, waiting) {
  return [...frames, ...(waiting > 0 ? [waitingLine(waiting)] : [])].join(BETWEEN_FRAMES);
}

/**
 * @param {number} maxBytes the most a wake may be, its row's bound
 * @param {number} [lineEndBytes] as `framed` takes it
 * @returns {number} the most its frames may take, leaving room for the longest line saying how many more wait
 */
export function wakeRoom(maxBytes, lineEndBytes = 1) {
  return maxBytes - carriedBytes(WAITING_LINE, lineEndBytes);
}

/**
 * @param {string[]} frames
 * @param {number} maxBytes the most a wake may be, its row's bound
 * @param {number} [lineEndBytes] as `framed` takes it
 * @returns {boolean} whether a wake of these frames stays within `maxBytes`, however many more wait
 */
export function fitsWake(frames, maxBytes, lineEndBytes = 1) {
  return carriedBytes(wakeText(frames, 0), lineEndBytes) <= wakeRoom(maxBytes, lineEndBytes);
}

/**
 * What a receiver hands over when it renews itself: a wake that carries no message, so that the turn
 * it starts arms the session's next receiver. It holds no frame, so its read marks nothing read.
 */
export const RENEWAL_NOTE = '[This wake carries no message: the board is renewing its receiver for this session, and nothing needs doing.]';

function waitingLine(waiting) {
  return waiting === 1
    ? '[1 more message is waiting on the board; it comes in a wake that follows.]'
    : `[${waiting} more messages are waiting on the board; they come in the wakes that follow.]`;
}

/** The line of a wake saying how many more wait, as `waitingLine` writes it. */
const WAITING = /\[(?:1 more message is waiting on the board; it comes in a wake that follows|\d+ more messages are waiting on the board; they come in the wakes that follow)\.\]/g;

/** The longest line saying how many more wait, with what stands between it and the last frame. */
const WAITING_LINE = `${BETWEEN_FRAMES}${waitingLine(Number.MAX_SAFE_INTEGER)}`;

/**
 * The messages a session shows it has, read from the text of its prompt-side event.
 *
 * A header counts where a closing line naming the same message follows it. No line of a body
 * begins unmarked, so no closing line stands inside a body: text in a body that imitates a header
 * counts only for a message whose own closing line is in the prompt, and nothing in a body hides
 * a frame after it. A frame therefore counts whatever its harness did to the text inside it, such
 * as writing its line ends as `\r\n` or changing its length; the stated length is for the reader.
 *
 * @param {string} prompt
 * @returns {{ id: BoardId, thread?: BoardId, from?: MemberId }[]} each message in the prompt, in the order they first
 *   appear, each once, with its thread and sender where its header names them, as a message the board cannot
 *   read names neither
 */
export function framedMessages(prompt) {
  const first = new Map();
  for (const { groups } of framesIn(withLineFeeds(prompt))) if (!first.has(groups.id)) first.set(groups.id, groups);
  return [...first.values()].map(({ id, thread, from }) => (from === undefined ? { id: BoardId.parse(id) } : { id: BoardId.parse(id), thread: BoardId.parse(thread), from: MemberId.parse(from) }));
}

/**
 * What stands beside the board's messages in a prompt, such as the words a person wrote below a wake their
 * harness gave them back to edit.
 *
 * @param {string} prompt
 * @returns {string} the prompt as it is where it holds no message; otherwise without each message's frame and the
 *   board's own lines of a wake, and without the white space around what is left
 */
export function withoutFrames(prompt) {
  const text = withLineFeeds(prompt);
  const frames = framesIn(text);
  if (frames.length === 0) return prompt;
  let from = 0;
  const beside = [];
  for (const { start, end } of [...frames, { start: text.length, end: text.length }]) {
    beside.push(text.slice(from, start));
    from = Math.max(from, end);
  }
  return beside.join('').replace(WAITING, '').trim();
}

const withLineFeeds = (text) => text.replaceAll('\r\n', '\n');

/** Each header in `text` whose message's closing line follows it, in order, with where that line ends. */
function framesIn(text) {
  return [...text.matchAll(HEADER)].flatMap(({ index, groups, 0: header }) => {
    const closing = closingLine(groups.id);
    const at = text.indexOf(closing, index + header.length - 1);
    return at === -1 ? [] : [{ groups, start: index, end: at + closing.length }];
  });
}

/**
 * @param {string} prompt
 * @returns {BoardId[]} the id of each message in the prompt (`framedMessages`)
 */
export function framedIds(prompt) {
  return framedMessages(prompt).map(({ id }) => id);
}

function sendersLines(text) {
  return `${SENDERS_LINE}${text.replace(LINE_BREAK, (lineBreak) => `${lineBreak}${SENDERS_LINE}`)}`;
}

function closingLine(id) {
  return `\nEnd of message ${id}.`;
}

/** What a frame of part of a message says it leaves out, of what the message carries. */
function leftOutOf(message) {
  const left = Object.entries(LEFT_OUT_IN_PART).filter(([name]) => message[name] !== undefined).map(([, called]) => called);
  return left.length === 0 ? '' : `, and ${left.join(' and ')} are left out`;
}

function frameOf({ id, thread, from, verifiedBy, project, effort, fields, attachments }, body, length = String(body.length)) {
  return `Message ${id} on thread ${thread} from ${from}, ${VOUCHED[verifiedBy]}${carriedOf({ project, effort, "its sender's fields": fields, attachments })}, ${length} characters follow:\n${body}${closingLine(id)}`;
}

/** Each thing the post carries, named, as JSON; nothing for one it does not carry. */
function carriedOf(named) {
  return Object.entries(named).filter(([, value]) => value !== undefined).map(([name, value]) => `, ${name} ${JSON.stringify(value)}`).join('');
}

/** The longest start of `text`, whole characters only, that is at most `bytes` bytes as `carriedBytes` counts. */
function startWithin(text, bytes, lineEndBytes) {
  let start = '';
  let used = 0;
  for (const character of text) {
    used += carriedBytes(character, lineEndBytes);
    if (used > bytes) break;
    start += character;
  }
  return start;
}
