import { createHash } from 'node:crypto';
import { deepFrozen } from './deep-frozen.mjs';
import { asCompared, filing, NEW_ASK, NO_ASK } from './filing.mjs';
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
 * The most UTF-8 bytes of declared texts a record keeps: with the posts of a turn and its reply beside
 * them, a record of ordinary text is then still one message of a networked board.
 */
export const MAX_KEPT_BYTES = 2 * MAX_TEXT_BYTES;

/** The most asks a record keeps, the latest, which is how many a prompt's door has to tell its agent of. */
export const MAX_ASKS = 8;

const RECORD = { prompts: 'list', said: 'object', declared: 'list', posts: 'list', asks: 'list', filed: 'list', untold: 'list' };
const PROMPT = { id: 'text', turn: 'text', text: 'text' };
const SAID = { reply: 'list', messages: 'object' };
const DECLARED = { id: 'text', text: 'string', ref: 'object?' };
const POST = { id: 'text', from: 'text', thread: 'text', replyTo: 'text?', text: 'string', filedBy: 'text', fields: 'object?' };
const ASK = { thread: 'text', line: 'line' };
const FILED = { turn: 'text' };
const UNTOLD = { text: 'text' };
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
 * taking each out once the board answered about it (`withPostAnswered`), so an end that is run twice, or one
 * another process finishes after a crash, makes the same posts.
 *
 * A record is a value: every change gives a new one and leaves the one it was given as it was.
 *
 * @typedef {{ id: string, turn: string, text: string }} Prompt a prompt the session was given: the id its post takes if the
 *   owner typed it, the turn its harness named with it, and what its text is matched by (`textKey`), never the text
 * @typedef {import('./filing.mjs').Declared & { id: string }} Declared a text a program said it typed, or was about to
 * @typedef {{ thread: string, line: string }} Ask a thread the owner wrote in, and the start of the first message of the owner's this record saw in it
 * @typedef {object} TurnRecord every id in it as text
 * @property {readonly Prompt[]} prompts what the session was given that no filed turn took, oldest first
 * @property {{ reply: readonly string[], messages: Readonly<Record<string, string>> }} said what the agent said of the turn, as `filing` takes it
 * @property {readonly Declared[]} declared the texts no prompt has matched yet, oldest first; one may be declared before its session starts
 * @property {readonly import('./filing.mjs').Filed[]} posts the posts of filed turns the board is not known to have, in the order to make them
 * @property {readonly Ask[]} asks the latest threads the owner wrote in, the latest first, so there is one exactly where the owner has ever written
 * @property {readonly string[]} untold what the session's user has yet to be told, each a sentence: a post the board will never take
 * @property {readonly string[]} filed the ids of the latest turns whose end is decided, as the harness names its turns
 */

/** @type {TurnRecord} the record of a member nothing has been said of */
export const EMPTY_TURN_RECORD = deepFrozen({ prompts: [], said: { reply: [], messages: {} }, declared: [], posts: [], asks: [], filed: [], untold: [] });

/**
 * The record once the session was given a prompt, whoever wrote it.
 *
 * @param {TurnRecord} record
 * @param {{ id: string, turn: string, text: string }} prompt `turn` as its harness names the turn, and the prompt's whole text
 * @returns {TurnRecord}
 */
export function withPrompt(record, { id, turn, text }) {
  return deepFrozen({ ...record, prompts: [...record.prompts, { id, turn, text: textKey(text) }].slice(-MAX_KEPT) });
}

/**
 * What a text is matched by: the same for two texts alike but for what a terminal changes of one on its way (`asCompared`).
 *
 * @param {string} text
 * @returns {string}
 */
export function textKey(text) {
  return createHash('sha256').update(asCompared(text)).digest('base64url');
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
 * The record once a turn's end is decided: the posts it makes (`filing`) are added to those still to
 * make, and what it used is gone. A prompt the turn did not take stays for a later turn; what the agent
 * said was said of this one. The end of a turn filed already changes nothing.
 *
 * @param {TurnRecord} record
 * @param {object} ended
 * @param {string} ended.turn the turn's id, as its harness names it
 * @param {string[]} ended.taken the ids of the record's prompts the turn took, whoever wrote them
 * @param {({ id: string, text: string } | { id: string, thread: string, line: string, answered: boolean })[]} ended.asked the
 *   owner's messages of the turn as `filing` takes them, each one from a reader with the start of its text
 * @param {boolean} ended.othersHandedOver as `filing` takes it
 * @param {Record<string, string>} ended.latest as `filing` takes it
 * @param {{ text: string, ids: string[] } | undefined} ended.reply as `filing` takes it
 * @returns {TurnRecord}
 */
export function withTurnFiled(record, { turn, taken, asked, othersHandedOver, latest, reply }) {
  if (record.filed.includes(turn)) return record;
  const { posts, declared } = filing({
    asked: asked.map((message) => (isPrompt(message) ? message : { id: message.id, thread: message.thread, answered: message.answered })),
    declared: [...record.declared], othersHandedOver, said: record.said, latest, reply, ownerKnown: record.asks.length > 0,
  });
  const written = [...asked.filter((message) => !isPrompt(message)), ...posts.filter(({ from }) => from === 'owner').map(({ thread, text }) => ({ thread, line: startOf(text) }))];
  return deepFrozen({
    ...record,
    said: EMPTY_TURN_RECORD.said,
    prompts: record.prompts.filter(({ id }) => !taken.includes(id)),
    declared,
    posts: [...record.posts, ...posts],
    asks: withAsks(record.asks, written),
    filed: [...record.filed, turn].slice(-MAX_KEPT),
  });
}

/**
 * The record once the board answered about a post it holds.
 *
 * - `taken`: the board has it, and it goes.
 * - `refused`, the board's reason: the board will never take it, so it goes and the user is to be told. Where a thread
 *   was to begin with it, the next post into that thread begins it instead.
 * - `failed`, the board's reason: the board failed in deciding it, and answers the same for that id for good, so it stays under a
 *   new one. With `tell`, the user is to be told too.
 *
 * A post that named one refused or renamed is another post from then on, and the board may already have refused it as it
 * was, so it takes a new id as well.
 *
 * @param {TurnRecord} record
 * @param {string} id the post's
 * @param {{ taken: true } | { refused: string } | { failed: string, tell?: boolean }} answer
 * @param {string[]} [ids] new ids, as many as the record holds posts
 * @returns {TurnRecord} the same record where it does not hold the post
 */
export function withPostAnswered(record, id, answer, ids = []) {
  const post = record.posts.find((each) => each.id === id);
  if (post === undefined) return record;
  const stays = answer.failed !== undefined;
  const posts = stays ? record.posts : record.posts.filter((each) => each !== post);
  if (answer.taken) return deepFrozen({ ...record, posts });
  const changed = posts.filter((each) => [each.id, each.thread, each.replyTo].includes(id));
  const renamed = new Map(changed.map((each, index) => [each.id, ids[index]]));
  const begins = changed.find(({ thread }) => thread === id);
  if (!stays && begins !== undefined) renamed.set(id, renamed.get(begins.id));
  const named = (name) => renamed.get(name) ?? name;
  const isGone = (name) => name === id && !renamed.has(id);
  return deepFrozen({
    ...record,
    posts: posts.map(({ replyTo, ...each }) => ({ ...each, id: named(each.id), thread: named(each.thread), ...(replyTo === undefined || (replyTo === id && !stays) ? {} : { replyTo: named(replyTo) }) })),
    asks: record.asks.filter(({ thread }) => !isGone(thread)).map((ask) => ({ ...ask, thread: named(ask.thread) })),
    said: withAsksNamed(record.said, (ask) => (isGone(ask) ? NEW_ASK : named(ask))),
    untold: [...record.untold, ...untoldOf(post, answer)].slice(-MAX_KEPT),
  });
}

function withAsksNamed({ reply, messages }, named) {
  return { reply: [...new Set(reply.map(named))], messages: Object.fromEntries(Object.entries(messages).map(([message, ask]) => [message, named(ask)])) };
}

function untoldOf({ from, text }, { refused, failed, tell = false }) {
  const which = `${from === 'owner' ? 'your message' : "the agent's reply"} "${startOf(text)}"`;
  if (refused !== undefined) return [`the board refused ${which}, so no reader has it: ${refused}`];
  return tell ? [`the board failed to take ${which}, which is asked of it again when this session's next turn ends: ${failed}`] : [];
}

/** @param {TurnRecord} record @returns {TurnRecord} the record once its user was told all of `untold` */
export function withAllTold(record) {
  return record.untold.length === 0 ? record : deepFrozen({ ...record, untold: [] });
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
    prompts: record.prompts.map((prompt) => withIds(shaped(prompt, PROMPT, REFUSAL), ['id'])),
    said: { reply: reply.map(askNamed), messages: Object.fromEntries(Object.entries(messages).map(([id, ask]) => [boardId(id), askNamed(ask)])) },
    declared: record.declared.map((declared) => withIds(shaped(declared, DECLARED, REFUSAL), ['id'])),
    posts: record.posts.map(filedPost),
    asks: record.asks.map((ask) => withIds(shaped(ask, ASK, REFUSAL), ['thread'])),
    filed: record.filed.map((turn) => shaped({ turn }, FILED, REFUSAL).turn),
    untold: record.untold.map((text) => shaped({ text }, UNTOLD, REFUSAL).text),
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

function isPromptOf({ prompts }, id) {
  return prompts.some((prompt) => prompt.id === id);
}

function isPrompt(message) {
  return 'text' in message;
}
