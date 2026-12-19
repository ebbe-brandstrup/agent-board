/** What the agent says in place of a thread for an ask that has none yet. */
export const NEW_ASK = 'new';

/**
 * @typedef {{ id: string, text: string }} Prompt
 * @typedef {object} Turn one turn of an agent's session, every id in it as text
 * @property {Prompt[]} prompts what the harness records as typed by a person, oldest first, each with
 *   the id minted for it
 * @property {string[]} declared the texts programs said they typed, not yet matched to a prompt
 * @property {{ id: string, thread: string, answered: boolean }[]} handed the owner's messages handed
 *   over in the turn, oldest first, and whether the board holds an answer to each
 * @property {{ reply?: string[], messages?: Record<string, string> }} said what the agent said: the
 *   asks its reply answers, and the ask each prompt it named belongs to. An ask is a thread on the
 *   board, the id of a prompt of this turn for the ask that prompt is in, or `NEW_ASK`
 * @property {Record<string, string>} latest the owner's latest message in each thread the agent named
 * @property {{ text: string, ids: string[] } | undefined} reply the turn's closing reply, with an id
 *   for each ask it may go to: as many as `handed`, `prompts` and `said.reply` together, and one
 *   more, is always enough. Undefined where the turn was interrupted
 * @property {'owner' | 'member' | 'background'} startedBy what began the turn: the owner's prompt, a
 *   wake the board gave it, or work of the session's own
 * @property {boolean} ownerKnown whether the owner has ever written to the session
 * @typedef {{ id: string, from: 'owner' | 'agent', thread: string, replyTo?: string, text: string,
 *   filedBy: 'agent' | 'default' | 'unfiled' }} Filed one post to make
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
 * - With no message from the owner and nothing said, the reply heads a thread of its own, unfiled, in
 *   a session the owner has written to whose turn no wake of the board's began. Otherwise it is not posted.
 *
 * A thread that is not on the board yet is the id of the first post into it, in the order given. The
 * same turn gives the same ids however many of its posts are on the board already.
 *
 * @param {Turn} turn
 * @returns {Filed[]} in the order to post them
 * @throws {RangeError} for a reply with fewer ids than the asks it may go to
 */
export function filing(turn) {
  const prompts = typedByTheOwner(turn.prompts, turn.declared);
  const asks = asksAsSaid(turn, prompts);
  const messages = filedPrompts(prompts, asks);
  return [...messages.filter(headsItsThread), ...messages.filter((message) => !headsItsThread(message)), ...filedReplies(turn, { asks, messages })];
}

function typedByTheOwner(prompts, declared) {
  const unspent = declared.map(asCompared);
  return prompts.filter(({ text }) => {
    const match = unspent.indexOf(asCompared(text));
    if (match !== -1) unspent.splice(match, 1);
    return match === -1;
  });
}

/** A text without what a terminal changes of it on the way: its line ends, and the white space around it. */
function asCompared(text) {
  return text.replaceAll('\r\n', '\n').trim();
}

/**
 * What the agent said, over the owner's own prompts alone: a prompt a program typed heads no thread,
 * so an ask named by one is a new ask.
 */
function asksAsSaid({ prompts, said }, owners) {
  const ownersIds = new Set(owners.map(({ id }) => id));
  const programs = new Set(prompts.map(({ id }) => id).filter((id) => !ownersIds.has(id)));
  const named = (ask) => (programs.has(ask) ? NEW_ASK : ask);
  const messages = new Map(Object.entries(said.messages ?? {}).filter(([id]) => ownersIds.has(id)).map(([id, ask]) => [id, named(ask)]));
  return { reply: (said.reply ?? []).map(named), messages };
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

function filedReplies(turn, { asks, messages }) {
  const { reply, handed } = turn;
  if (reply === undefined || reply.text.trim() === '') return [];
  const post = (index, thread, filedBy) => {
    const id = replyId(reply, index);
    const replyTo = thread === undefined ? undefined : latestMessage(thread, turn, messages);
    return { id, from: 'agent', thread: thread ?? id, ...(replyTo === undefined ? {} : { replyTo }), text: reply.text, filedBy };
  };
  if (asks.reply.length > 0) return threadsNamed(asks, messages).map((thread, index) => post(index, thread, 'agent'));
  if (handed.length + messages.length > 0) {
    return threadsOf(handed, messages).flatMap((thread, index) => (isAnswered(thread, handed, messages) ? [] : [post(index, thread, 'default')]));
  }
  return turn.ownerKnown && turn.startedBy !== 'member' ? [post(0, undefined, 'unfiled')] : [];
}

/** The thread of each ask the agent named for its reply, each once; undefined for one the reply itself heads. */
function threadsNamed(asks, messages) {
  const threadOfPrompt = new Map(messages.map(({ id, thread }) => [id, thread]));
  const theRest = messages.find(({ id }) => !asks.messages.has(id));
  const newAsk = asks.reply[0] === NEW_ASK ? theRest?.thread : undefined;
  return [...new Set(asks.reply.map((ask) => (ask === NEW_ASK ? newAsk : threadOfPrompt.get(ask) ?? ask)))];
}

function threadsOf(handed, messages) {
  return [...new Set([...handed, ...messages].map(({ thread }) => thread))];
}

function isAnswered(thread, handed, messages) {
  return !messages.some((message) => message.thread === thread) && handed.findLast((message) => message.thread === thread).answered;
}

/** The owner's latest message in a thread: one typed this turn, else one handed over in it, else the latest before it. */
function latestMessage(thread, { handed, latest }, messages) {
  const inThread = (message) => message.thread === thread;
  return (messages.findLast(inThread) ?? handed.findLast(inThread))?.id ?? latest[thread];
}

function replyId({ ids }, index) {
  if (ids[index] === undefined) throw new RangeError(`a turn's reply needs an id for each ask it may go to, and this one was given ${ids.length}`);
  return ids[index];
}

function headsItsThread({ id, thread }) {
  return id === thread;
}
