import { MAX_FIELDS } from './post-fields.mjs';

/** What the agent says in place of a thread for an ask that has none yet. */
export const NEW_ASK = 'new';

/** What the agent says of a reply that is for no ask of the owner's. */
export const NO_ASK = 'none';

/**
 * @typedef {{ text: string, ref?: Reference }} Declared a text a program said it typed, and where
 *   the program keeps it
 * @typedef {import('./post-fields.mjs').Reference} Reference
 * @typedef {{ id: string, text: string }} Prompt what the harness records as typed by a person, with
 *   the id minted for it
 * @typedef {{ id: string, thread: string, answered: boolean }} Handed a message the owner sent from a
 *   reader, handed over in the turn, and whether the board holds the agent's own reply to it
 * @typedef {object} Turn one turn of an agent's session, every id in it as text
 * @property {(Prompt | Handed)[]} asked the owner's messages of the turn, oldest first
 * @property {Declared[]} declared the texts programs said they typed, not yet matched to a prompt
 * @property {boolean} othersHandedOver whether the receiver handed over a message from another member
 *   than the owner in the turn
 * @property {{ reply?: string[], messages?: Record<string, string> }} said what the agent said: the
 *   asks its reply answers, and the ask each prompt it named belongs to. An ask is a thread on the
 *   board, the id of a prompt of this turn for the ask that prompt is in, or `NEW_ASK`: for a prompt,
 *   one it heads, and for the reply, each ask the turn's prompts open. A reply may instead be
 *   `NO_ASK`, which counts only where no ask is named and the owner wrote nothing in the turn, so it
 *   never withholds an answer to the owner
 * @property {Record<string, string>} latest the owner's latest message in each thread the agent named
 * @property {{ text: string, ids: string[] } | undefined} reply the turn's closing reply, with an id
 *   for each ask it may go to: as many as `asked` and `said.reply` together, and one more, is always
 *   enough. Undefined where the turn was interrupted
 * @property {boolean} ownerKnown whether the owner has ever written to the session
 * @typedef {{ id: string, from: 'owner' | 'agent', thread: string, replyTo?: string, text: string,
 *   filedBy: 'agent' | 'default' | 'unfiled' | 'aside', fields?: { typed: Reference[] } }} Filed one
 *   post to make
 */

/**
 * The posts a finished turn makes: the owner's typed messages and the agent's reply, each in the ask
 * it belongs to.
 *
 * - A prompt that matches a declared text is the program's, and posts nothing; each declaration is
 *   spent by one prompt.
 * - A message from a reader is on the board already and stays in its thread. A prompt goes to the ask
 *   the agent gave it, and the others are one ask: the first the agent named for the reply, else a new one.
 * - The reply goes to each ask the agent named for it, else to each ask with a message of this turn
 *   that the agent has not answered itself, and answers that ask's latest message from the owner.
 * - With no message from the owner and nothing said, the reply heads a thread of its own. It is an
 *   aside where the turn spent a declaration or held another member's message, naming the references
 *   of the latest `MAX_FIELDS` declarations it spent, and unfiled otherwise. It is not posted where the agent said it is
 *   for no ask, nor in a session the owner has never written to.
 *
 * A thread that is not on the board yet is the id of the first post into it, in the order given. A
 * turn filed again gives no id to another post, though some of its posts are on the board by then and
 * answer messages of the turn, as long as everything else in it is the same.
 *
 * @param {Turn} turn
 * @returns {{ posts: Filed[], declared: string[] }} the posts in the order to make them, and the
 *   declarations no prompt spent, as they were given
 * @throws {RangeError} for a reply with fewer ids than the asks it may go to
 */
export function filing(turn) {
  const { typed, spent, unspent } = typedByTheOwner(turn.asked.filter(isPrompt), turn.declared);
  const asks = asksAsSaid(turn, typed);
  const filed = new Map(filedPrompts(typed, asks).map((post) => [post.id, post]));
  const messages = turn.asked.flatMap((message) => (isPrompt(message) ? (filed.get(message.id) ?? []) : message));
  const prompts = [...filed.values()];
  return {
    posts: [...prompts.filter(headsItsThread), ...prompts.filter((post) => !headsItsThread(post)), ...filedReplies(turn, { asks, messages, spent })],
    declared: unspent,
  };
}

function isPrompt(message) {
  return 'text' in message;
}

function typedByTheOwner(prompts, declared) {
  const unspent = [...declared];
  const spent = [];
  const typed = prompts.filter(({ text }) => {
    const match = unspent.findIndex((each) => asCompared(each.text) === asCompared(text));
    if (match !== -1) spent.push(...unspent.splice(match, 1));
    return match === -1;
  });
  return { typed, spent, unspent };
}

/** @param {string} text @returns {string} the text without what a terminal changes of it on the way: its line ends, and the white space around it */
export function asCompared(text) {
  return text.replaceAll('\r\n', '\n').trim();
}

/**
 * What the agent said, over the owner's own prompts alone: a prompt a program typed heads no thread,
 * so an ask named by one is a new ask.
 */
function asksAsSaid({ asked, said }, owners) {
  const ownersIds = new Set(owners.map(({ id }) => id));
  const programs = new Set(asked.filter(isPrompt).map(({ id }) => id).filter((id) => !ownersIds.has(id)));
  const named = (ask) => (programs.has(ask) ? NEW_ASK : ask);
  const messages = new Map(Object.entries(said.messages ?? {}).filter(([id]) => ownersIds.has(id)).map(([id, ask]) => [id, named(ask)]));
  const reply = said.reply ?? [];
  return { reply: reply.filter((ask) => ask !== NO_ASK).map(named), forNoAsk: reply.includes(NO_ASK), messages };
}

function filedPrompts(prompts, asks) {
  const theRest = prompts.filter(({ id }) => !asks.messages.has(id));
  const askOfTheRest = asks.reply[0] ?? NEW_ASK;
  const askOf = new Map(prompts.map(({ id }) => [id, asks.messages.get(id) ?? (askOfTheRest === NEW_ASK ? theRest[0].id : askOfTheRest)]));
  return prompts.map(({ id, text }) => {
    const filedBy = asks.messages.has(id) || asks.reply.length > 0 ? 'agent' : 'default';
    return { id, from: 'owner', thread: threadOf(id, askOf), text, filedBy };
  });
}

/**
 * The thread a prompt is in, following asks named by other prompts of the turn to a thread on the
 * board or to a prompt in an ask of its own. Prompts that name each other are headed by the oldest.
 */
function threadOf(prompt, askOf) {
  const passed = [];
  let at = prompt;
  while (askOf.has(at) && !passed.includes(at)) {
    passed.push(at);
    const ask = askOf.get(at);
    if (ask === NEW_ASK) return at;
    at = ask;
  }
  if (!askOf.has(at)) return at;
  const circle = passed.slice(passed.indexOf(at));
  return [...askOf.keys()].find((id) => circle.includes(id));
}

function filedReplies(turn, { asks, messages, spent }) {
  const { reply, latest } = turn;
  if (reply === undefined || reply.text.trim() === '') return [];
  const post = (index, thread, filedBy, fields) => {
    const id = replyId(reply, index);
    const replyTo = messages.findLast((message) => message.thread === thread)?.id ?? latest[thread];
    return { id, from: 'agent', thread: thread ?? id, ...(replyTo === undefined ? {} : { replyTo }), text: reply.text, filedBy, ...(fields === undefined ? {} : { fields }) };
  };
  if (asks.reply.length > 0) return threadsNamed(asks.reply, messages).map((thread, index) => post(index, thread, 'agent'));
  if (messages.length > 0) {
    return threadsOf(messages).flatMap((thread, index) => (isAnswered(thread, messages) ? [] : [post(index, thread, 'default')]));
  }
  if (!turn.ownerKnown || asks.forNoAsk) return [];
  return spent.length > 0 || turn.othersHandedOver ? [post(0, undefined, 'aside', typedFields(spent))] : [post(0, undefined, 'unfiled')];
}

/**
 * The references of the declarations a turn spent, as a post's `typed` field, where any was given
 * one: the latest `MAX_FIELDS`, as many as a post holds, so a busy turn still posts its reply.
 */
function typedFields(spent) {
  const typed = spent.flatMap(({ ref }) => (ref === undefined ? [] : [ref])).slice(-MAX_FIELDS);
  return typed.length > 0 ? { typed } : undefined;
}

/** The thread of each ask the agent named for its reply, each once; undefined for one the reply itself heads. */
function threadsNamed(named, messages) {
  const threadOfMessage = new Map(messages.map(({ id, thread }) => [id, thread]));
  const opened = threadsOf(messages.filter((message) => isPrompt(message) && headsItsThread(message)));
  const newAsks = opened.length > 0 ? opened : [undefined];
  return [...new Set(named.flatMap((ask) => (ask === NEW_ASK ? newAsks : [threadOfMessage.get(ask) ?? ask])))];
}

function threadsOf(messages) {
  return [...new Set(messages.map(({ thread }) => thread))];
}

/** Whether the agent answered every message of the turn in this thread itself; a prompt is not on the board to be answered yet. */
function isAnswered(thread, messages) {
  return messages.every((message) => message.thread !== thread || message.answered === true);
}

function replyId({ ids }, index) {
  if (ids[index] === undefined) throw new RangeError(`a turn's reply needs an id for each ask it may go to, and this one was given ${ids.length}`);
  return ids[index];
}

function headsItsThread({ id, thread }) {
  return id === thread;
}
