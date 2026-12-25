import { deepFrozen } from './deep-frozen.mjs';
import { filing, NEW_ASK, NO_ASK } from './filing.mjs';
import { BoardId } from './ids.mjs';
import { postFields } from './post-fields.mjs';
import { FILED_BY } from './records.mjs';
import { BoardRefusal } from './refusal.mjs';
import { holding, parsedJson, shaped } from './shape.mjs';
import { MAX_SHORT_LINE_LENGTH } from './short-line.mjs';
import { MAX_TEXT_BYTES, requireWithinLimit } from './text-limit.mjs';

/** The most prompts, declared texts and filed turns a record keeps, each the latest. */
export const MAX_KEPT = 64;

/**
 * The most UTF-8 bytes of prompts a record keeps, and of declared texts: with the posts of a turn and its
 * reply beside them, a record of ordinary text is then still one message of a networked board.
 */
export const MAX_KEPT_BYTES = 2 * MAX_TEXT_BYTES;

/** The most asks a record keeps, the latest, which is how many a prompt's door has to tell its agent of. */
export const MAX_ASKS = 8;

const RECORD = { asked: 'list', othersHandedOver: 'boolean', said: 'object', declared: 'list', posts: 'list', asks: 'list', filed: 'list' };
const PROMPT = { id: 'text', text: 'string' };
const HANDED = { id: 'text', thread: 'text', line: 'line' };
const SAID = { reply: 'list', messages: 'object' };
const DECLARED = { id: 'text', text: 'string', ref: 'object?' };
const POST = { id: 'text', from: 'text', thread: 'text', replyTo: 'text?', text: 'string', filedBy: 'text', fields: 'object?' };
const ASK = { thread: 'text', line: 'line' };
const FILED = { turn: 'text' };
const REFUSAL = { code: 'bad-record', what: "a member's turn record" };

/**
 * A member's turn record: what its doors, its agent and the programs that type to it have said of
 * the turn its session is in, and what the turns before it still have to post. Only processes acting
 * as the member write it, each write a change of the record as it is at the write, so none loses
 * what another said.
 *
 * A turn's end is decided once. `withTurnFiled` takes what the turn used out of the record and puts
 * the posts it makes in, each with its id, in one change, and keeps the turn's id, so an end told
 * again, or late, changes nothing of the turn that follows. Posting is then only making those posts and
 * taking each out once the board has it (`withoutPosted`), so an end that is run twice, or one
 * another process finishes after a crash, makes the same posts.
 *
 * A record is a value: every change gives a new one and leaves the one it was given as it was.
 *
 * @typedef {{ id: string, text: string }} Prompt a prompt the session was given, with the id its post takes if the owner typed it
 * @typedef {{ id: string, thread: string, line: string }} Handed a message from the owner a receiver handed over, and the start of its text
 * @typedef {import('./filing.mjs').Declared & { id: string }} Declared a text a program said it typed, or was about to
 * @typedef {{ thread: string, line: string }} Ask a thread the owner wrote in, and the start of the first message of the owner's this record saw in it
 * @typedef {object} TurnRecord every id in it as text
 * @property {readonly (Prompt | Handed)[]} asked what the session was given since the last turn that was filed, oldest first
 * @property {boolean} othersHandedOver whether a receiver handed over a message from another member than the owner since then
 * @property {{ reply: readonly string[], messages: Readonly<Record<string, string>> }} said what the agent said of the turn, as `filing` takes it
 * @property {readonly Declared[]} declared the texts no prompt has matched yet, oldest first; one may be declared before its session starts
 * @property {readonly import('./filing.mjs').Filed[]} posts the posts of filed turns the board is not known to have, in the order to make them
 * @property {readonly Ask[]} asks the latest threads the owner wrote in, the latest first, so there is one exactly where the owner has ever written
 * @property {readonly string[]} filed the ids of the latest turns whose end is decided, as the harness names its turns
 */

/** @type {TurnRecord} the record of a member nothing has been said of */
export const EMPTY_TURN_RECORD = deepFrozen({ asked: [], othersHandedOver: false, said: { reply: [], messages: {} }, declared: [], posts: [], asks: [], filed: [] });

/**
 * The record once the session was given a prompt: the prompt itself, or, where a receiver wrote it,
 * the messages from the owner it handed over. One the record holds already, by its id, is not added again.
 *
 * @param {TurnRecord} record
 * @param {{ asked?: (Prompt | Handed)[], othersHandedOver?: boolean }} given
 * @returns {TurnRecord}
 * @throws {BoardRefusal} `too-large` for a prompt over the board's limit, which no post could carry
 */
export function withPrompt(record, { asked = [], othersHandedOver = false }) {
  asked.filter(isPrompt).forEach(({ text }) => requireWithinLimit(text));
  const held = new Set(record.asked.map(({ id }) => id));
  const kept = latestKept([...record.asked, ...asked.filter(({ id }) => !held.has(id))]);
  return deepFrozen({ ...record, asked: kept, othersHandedOver: record.othersHandedOver || othersHandedOver });
}

/**
 * @param {TurnRecord} record
 * @param {string} ask what the agent names: a thread's id, a prompt's, `NEW_ASK` or `NO_ASK`
 * @returns {boolean} whether it is a thread the board has to hold, rather than one the turn makes, or an
 *   ask the record keeps, whose first post may still be waiting to be made
 */
export function isAThreadOfTheBoard(record, ask) {
  return ask !== NEW_ASK && ask !== NO_ASK && !isPromptOf(record, ask) && !record.asks.some(({ thread }) => thread === ask);
}

/**
 * The record once the agent said which ask its reply is for, one more where it said another before,
 * or which ask one of the turn's prompts belongs to, in place of what it said of that prompt before.
 *
 * @param {TurnRecord} record
 * @param {{ ask: string, message?: string }} said
 * @returns {TurnRecord}
 * @throws {BoardRefusal} `bad-invocation` for a message that is no prompt of the turn, and for `NO_ASK` said of a message
 */
export function withSaid(record, { ask, message }) {
  if (message === undefined) return deepFrozen({ ...record, said: { ...record.said, reply: [...new Set([...record.said.reply, ask])] } });
  if (ask === NO_ASK) throw new BoardRefusal('bad-invocation', '`none` says that the reply is for no ask, so it takes no --message');
  if (!isPromptOf(record, message)) throw new BoardRefusal('bad-invocation', `${message} is not one of this turn's typed messages; one already on the board is moved with \`board file\``);
  return deepFrozen({ ...record, said: { ...record.said, messages: { ...record.said.messages, [message]: ask } } });
}

/**
 * The record once a program said it types `text` to the session, or is about to.
 *
 * @param {TurnRecord} record
 * @param {Declared} declared `id` is this declaration's own, so a text declared twice is typed twice
 * @returns {TurnRecord}
 * @throws {BoardRefusal} `too-large` for a text over the board's limit; `bad-field` for a malformed reference
 */
export function withDeclared(record, declared) {
  requireWithinLimit(declared.text);
  if (declared.ref !== undefined) postFields({ typed: [declared.ref] });
  return deepFrozen({ ...record, declared: latestKept([...record.declared, declared]) });
}

/**
 * How many ids the reply of a turn that ends now may need, so its door can mint them.
 *
 * @param {TurnRecord} record
 * @returns {number}
 */
export function replyIdsNeeded({ asked, said }) {
  return asked.length + said.reply.length + 1;
}

/**
 * The record once a turn's end is decided: the posts it makes (`filing`) are added to those still to
 * make, and what it used is gone. What the session was given that the turn does not name stays for a
 * later turn; what the agent said was said of this one. The end of a turn filed already changes nothing.
 *
 * @param {TurnRecord} record
 * @param {object} ended
 * @param {string} ended.turn the turn's id, as its harness names it
 * @param {string[]} ended.asked the ids of the prompts the harness records as typed in the turn, and of the messages handed over in it
 * @param {string[]} ended.notTyped the ids of the prompts it records as typed by no person
 * @param {string[]} ended.answered the ids of the messages handed over that the board holds an answer to
 * @param {Record<string, string>} ended.latest as `filing` takes it
 * @param {{ text: string, ids: string[] } | undefined} ended.reply as `filing` takes it, with `replyIdsNeeded` ids
 * @returns {TurnRecord}
 */
export function withTurnFiled(record, { turn, asked: ofTheTurn, notTyped, answered, latest, reply }) {
  if (record.filed.includes(turn)) return record;
  const asked = record.asked.filter(({ id }) => ofTheTurn.includes(id));
  const { posts, declared } = filing({
    asked: asked.map((message) => (isPrompt(message) ? message : { id: message.id, thread: message.thread, answered: answered.includes(message.id) })),
    declared: [...record.declared], othersHandedOver: record.othersHandedOver, said: record.said, latest, reply, ownerKnown: record.asks.length > 0,
  });
  const written = [...asked.filter((message) => !isPrompt(message)), ...posts.filter(({ from }) => from === 'owner').map(({ thread, text }) => ({ thread, line: startOf(text) }))];
  return deepFrozen({
    ...EMPTY_TURN_RECORD,
    asked: record.asked.filter(({ id }) => !ofTheTurn.includes(id) && !notTyped.includes(id)),
    declared,
    posts: [...record.posts, ...posts],
    asks: withAsks(record.asks, written),
    filed: [...record.filed, turn].slice(-MAX_KEPT),
  });
}

/**
 * @param {TurnRecord} record
 * @param {string[]} ids of the posts the board has, or will never take
 * @returns {TurnRecord} the record without them
 */
export function withoutPosted(record, ids) {
  return deepFrozen({ ...record, posts: record.posts.filter(({ id }) => !ids.includes(id)) });
}

/**
 * The start of a text, as a line that names it: its first line with anything in it, cut to the length of a short line.
 *
 * @param {string} text
 * @returns {string}
 */
export function startOf(text) {
  const line = text.split(/[\p{Cc}\u2028\u2029]+/u).map((each) => each.trim()).find((each) => each !== '') ?? '(blank)';
  return line.slice(0, MAX_SHORT_LINE_LENGTH);
}

/** @param {TurnRecord} record @returns {string} the record's text */
export function serialiseTurnRecord(record) {
  return JSON.stringify(record);
}

/**
 * @param {string} text
 * @returns {TurnRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not what `serialiseTurnRecord` writes
 */
export function parseTurnRecord(text) {
  const { said, ...record } = shaped(parsedJson(text, REFUSAL), RECORD, REFUSAL);
  const { reply, messages } = shaped(said, SAID, REFUSAL);
  return deepFrozen({
    ...record,
    asked: record.asked.map((message) => withIds(shaped(message, isPrompt(message ?? {}) ? PROMPT : HANDED, REFUSAL), ['id', 'thread'])),
    said: { reply: reply.map(askNamed), messages: Object.fromEntries(Object.entries(messages).map(([id, ask]) => [boardId(id), askNamed(ask)])) },
    declared: record.declared.map((declared) => withIds(shaped(declared, DECLARED, REFUSAL), ['id'])),
    posts: record.posts.map(filedPost),
    asks: record.asks.map((ask) => withIds(shaped(ask, ASK, REFUSAL), ['thread'])),
    filed: record.filed.map((turn) => shaped({ turn }, FILED, REFUSAL).turn),
  });
}

function filedPost(plain) {
  const post = withIds(shaped(plain, POST, REFUSAL), ['id', 'thread', 'replyTo']);
  if (!['owner', 'agent'].includes(post.from) || !FILED_BY.includes(post.filedBy)) throw new BoardRefusal(REFUSAL.code, `a post in ${REFUSAL.what} is from the owner or the agent, filed by ${FILED_BY.join(', ')}`);
  return post;
}

function askNamed(ask) {
  return ask === NEW_ASK || ask === NO_ASK ? ask : boardId(ask);
}

function withIds(fields, names) {
  for (const name of names.filter((each) => each in fields)) boardId(fields[name]);
  return fields;
}

function boardId(text) {
  return holding(REFUSAL, () => BoardId.parse(text)).toString();
}

/** The asks once the owner wrote in those of `written`, oldest first: the latest first, each under the line it was first known by. */
function withAsks(asks, written) {
  const moved = written.reduce((known, { thread, line }) => {
    const before = known.find((ask) => ask.thread === thread);
    return [before ?? { thread, line }, ...known.filter((ask) => ask !== before)];
  }, asks);
  return moved.slice(0, MAX_ASKS);
}

/** The latest of `items`, oldest first, that are at most `MAX_KEPT` and hold at most `MAX_KEPT_BYTES` of text together. */
function latestKept(items) {
  const bytesFrom = (index) => items.slice(index).reduce((bytes, { text = '' }) => bytes + Buffer.byteLength(text, 'utf8'), 0);
  let first = Math.max(0, items.length - MAX_KEPT);
  while (bytesFrom(first) > MAX_KEPT_BYTES) first += 1;
  return items.slice(first);
}

function isPromptOf({ asked }, id) {
  return asked.some((message) => message.id === id && isPrompt(message));
}

function isPrompt(message) {
  return 'text' in message;
}
