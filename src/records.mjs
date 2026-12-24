import { BoardId, requireBoardId } from './ids.mjs';
import { MemberId, requireMemberId } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { kinded } from './shape.mjs';

/**
 * What each state a member can be in (`member-state.mjs`) means for a message posted to it, and what
 * to do about it: the board's wording, which every answer that carries a state gives as its `means`.
 * Each says only what the state is and what the board does with such a message, true for every
 * supported harness: `working` is a turn claim alone, which holds with no receiver attached, and not
 * every harness hands a message to a session's next turn.
 */
const STATE_MEANINGS = Object.freeze({
  working: "The member's session is in a turn; a message posted to it now reaches the session where its receiver is attached, and otherwise waits on the board unread for the member's next session or run; it need not be posted again.",
  listening: "A receiver of the member's is attached, or its heartbeat is live, so a message posted to it now is handed to the member when it next looks for its messages; it need not be posted again.",
  deaf: "The member has no receiver attached and its session is not in a turn, so a message posted to it waits on the board unread until the member's next session or run takes it; it need not be posted again.",
  offline: "The member's harness has ended, so a message posted to it waits on the board unread until the member's next session or run takes it; it need not be posted again.",
});

/** What a member that is not present, neither working nor listening, means for a message posted to it, and what to do. */
export const MEANING_OF_ABSENCE = "The member is neither in a turn nor listening, so a message posted to it waits on the board unread until its next session, run or listen takes it, and need not be posted again; `board state` says which state it is in and since when, and `board heartbeat` makes a member that no harness runs present.";

/** What is known of a request that waits queued, by why it waits (`forwarder/submission.mjs`). */
const QUEUED_MEANINGS = Object.freeze({
  'no-forwarder': 'The request is on the board, and no forwarder was found to take it.',
  unreachable: 'The request is on the board, and whether a forwarder has taken it could not be seen, for the reason `why` gives.',
});

/** What becomes of a queued request, and what to do, by what it asks for. */
const QUEUED_REQUESTS = Object.freeze({
  post: 'The post is delivered once a forwarder takes it, unless it refuses it, and need not be posted again: posting it again makes a second message, unless --id gives its id. `board facts` shows it `delivered` once it is; where it stays undelivered, tell whoever runs the board.',
  read: 'The read is recorded once a forwarder takes it, unless it refuses it, and need not be asked for again. `board facts` shows the message `read` once it is; where it stays unread, tell whoever runs the board.',
});

/**
 * The kinds of fact the board records about a post, each with the fields its record carries beside
 * those every fact carries, and, for a kind its sender must act on, what it means. A fact that carries
 * nothing more is answered by its time alone (`factAnswer`).
 */
const FACTS = Object.freeze({
  delivered: { fields: {} },
  read: { fields: {} },
  answered: { fields: {} },
  undeliverable: { fields: { state: 'text', since: 'time?' }, means: ({ state }) => meaningOfUndeliverable(state) },
});

/** The kinds of fact the board records about a post. */
export const FACT_KINDS = Object.freeze(Object.keys(FACTS));

/** Every field some kind of fact carries beside those every fact carries, each once, by name. */
export const CARRIED_FIELDS = Object.freeze([...new Set(Object.values(FACTS).flatMap(({ fields }) => Object.keys(fields)))]);

/**
 * What the board verified a post's sender by, recorded with the post by the forwarder that decides it:
 * the operating-system user that owns the sender's outbox, which the grants name for it; the sender's
 * credential, the only one the server lets write its requests; or nothing beyond the grants, which
 * take any outbox in the member's folder as the member's.
 */
export const VERIFIED_BY = Object.freeze(['os-user', 'credential', 'grants-alone']);

/** The serialised fields of each kind of record, besides `kind`. */
const POST_FIELDS = { id: 'text', from: 'text', to: 'text', text: 'string', verifiedBy: 'text', thread: 'text', at: 'time', replyTo: 'text?' };
const FACT_FIELDS = { id: 'text', fact: 'text', about: 'text', by: 'text', at: 'time' };
const MEMBER_FIELDS = ['from', 'to', 'by'];
const BOARD_ID_FIELDS = ['id', 'thread', 'replyTo', 'about'];
const REFUSAL = { code: 'bad-record', what: 'a record' };

/**
 * @typedef {Readonly<{ kind: 'post', id: BoardId, from: MemberId, to: MemberId, text: string,
 *   verifiedBy: 'os-user' | 'credential' | 'grants-alone', thread: BoardId, at: string, replyTo?: BoardId }>} Post
 * @typedef {Readonly<{ kind: 'fact', id: string, fact: 'delivered' | 'read' | 'answered' | 'undeliverable',
 *   about: BoardId, by: MemberId, at: string, state?: string, since?: string }>} Fact a fact's `id` is
 *   `about.factId(fact)`; `state` and `since` are an undeliverable fact's alone
 */

/**
 * Makes a post. A reply (`replyTo` given) belongs to its parent's thread; any other post starts a
 * thread whose id is its own id.
 *
 * @param {object} input
 * @param {BoardId} input.id the id its sender gave it
 * @param {MemberId} input.from
 * @param {MemberId} input.to
 * @param {string} input.text
 * @param {'os-user' | 'credential' | 'grants-alone'} input.verifiedBy what the board verified its sender by, one of `VERIFIED_BY`
 * @param {BoardId} [input.replyTo] the id of the post this one answers
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {(id: BoardId) => BoardId | undefined} input.threadOf the thread of a known post, or
 *   undefined for an id the board does not hold
 * @returns {Post}
 * @throws {BoardRefusal} `bad-member` for a sender or recipient that is not a `MemberId`;
 *   `bad-record` for an id or `replyTo` that is not a `BoardId`, a `verifiedBy` not in `VERIFIED_BY`,
 *   or any other malformed field; `unknown-parent` when `threadOf` does not know a well-formed `replyTo`
 */
export function newPost({ id, from, to, text, verifiedBy, replyTo, at, threadOf }) {
  const post = { kind: 'post', id: boardIdAsText(id), from: memberIdAsText(from), to: memberIdAsText(to), text, verifiedBy, replyTo: replyTo === undefined ? undefined : boardIdAsText(replyTo), at };
  refuseMalformedBeforeParentLookup(post);
  const thread = replyTo === undefined ? id : parentThread(replyTo, threadOf);
  return checkedRecord({ ...post, thread: boardIdAsText(thread) });
}

/**
 * Makes a fact: a record that something happened to a post. Its id is the post's id and the fact's
 * kind, so a post has one fact of each kind however often it is recorded.
 *
 * @param {object} input
 * @param {'delivered' | 'read' | 'answered' | 'undeliverable'} input.fact what happened
 * @param {BoardId} input.about the id of the post it happened to
 * @param {MemberId} input.by the member that brought it about; for an undeliverable fact, the member
 *   it could not be delivered to
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {string} [input.state] an undeliverable fact's alone, and required there: the state its member
 *   was in when it was written, one `meaningOfState` names
 * @param {string} [input.since] an undeliverable fact's alone: since when its member was in that state,
 *   absent where that is unknown
 * @returns {Fact}
 * @throws {BoardRefusal} `bad-member` for a `by` that is not a `MemberId`; `bad-fact` for text
 *   that names no kind in `FACT_KINDS`; `bad-record` for an `about` that is not a `BoardId`, a `state`
 *   or `since` given to a kind that carries neither, or any other malformed field, a missing or
 *   non-text `fact` included
 */
export function newFact({ fact, about, by, at, state, since }) {
  const subject = requireBoardId(about);
  return checkedRecord({ kind: 'fact', id: typeof fact === 'string' ? subject.factId(fact) : undefined, fact, about: subject.toString(), by: memberIdAsText(by), at, state, since });
}

/**
 * What the board answers for a fact it holds, as `facts` gives it beside the others: the fact's time,
 * or, for a kind its sender must act on, its time and the fields its kind carries, with what it means
 * (`means`).
 *
 * @param {Fact} fact
 * @returns {string | { at: string, state: string, since?: string, means: string }}
 */
export function factAnswer(fact) {
  const { means } = FACTS[fact.fact];
  if (means === undefined) return fact.at;
  const carried = Object.fromEntries(carriedFields(fact.fact).filter((name) => fact[name] !== undefined).map((name) => [name, fact[name]]));
  return { at: fact.at, ...carried, means: means(fact) };
}

/**
 * The fields a fact of `kind` carries beside those every fact carries, by name, as its kind's row
 * says: none for most kinds, `state` and `since` for an undeliverable fact.
 *
 * @param {string} kind one of `FACT_KINDS`
 * @returns {string[]}
 */
export function carriedFields(kind) {
  return Object.keys(FACTS[kind].fields);
}

/**
 * The kinds of fact that are a post's outcome, the one that wins first: a read after an undeliverable
 * fact is the outcome, as the message was read after all. Every store finds a post's outcome by
 * these kinds and leaves the choice among them to `outcomeOf`.
 */
export const OUTCOME_KINDS = Object.freeze(['read', 'undeliverable']);

/**
 * A post's outcome, from the facts held of it as `facts` answers them: the first of `OUTCOME_KINDS`
 * held, and otherwise none yet.
 *
 * @param {Record<string, unknown>} facts
 * @returns {'read' | 'undeliverable' | undefined}
 */
export function outcomeOf(facts) {
  return OUTCOME_KINDS.find((kind) => kind in facts);
}

/**
 * The outcome kinds that win over `kind`: a fact of `kind` is written only where none of them is held.
 *
 * @param {string} kind one of `OUTCOME_KINDS`
 * @returns {string[]}
 * @throws {RangeError} for a kind that is no outcome
 */
export function outcomesOutranking(kind) {
  const rank = OUTCOME_KINDS.indexOf(kind);
  if (rank === -1) throw new RangeError(`${kind} is not one of the outcome kinds, ${OUTCOME_KINDS.join(', ')}`);
  return OUTCOME_KINDS.slice(0, rank);
}

/**
 * What a member's state means for a message posted to it, and what to do: the board's wording for
 * every answer that carries a state.
 *
 * @param {'working' | 'listening' | 'deaf' | 'offline'} state
 * @returns {string}
 */
export function meaningOfState(state) {
  return STATE_MEANINGS[state];
}

/**
 * What it means that a request waits queued, and what to do.
 *
 * @param {'post' | 'read'} asked what the request asks for
 * @param {'no-forwarder' | 'unreachable'} queued why it waits, as a command with no time limit
 *   answers it: a read the door of a harness waits on with a time limit, as `board-read`, is
 *   answered queued `time-limit` to that door, which acts on no meaning, so none is written for it
 * @returns {string}
 */
export function meaningOfQueued(asked, queued) {
  return `${QUEUED_MEANINGS[queued]} ${QUEUED_REQUESTS[asked]}`;
}

/**
 * What an undeliverable fact means, in one sentence naming the state its member was in, for a sender
 * that learns of it from an answer: no session of the member was in reach to read the message for the
 * board's bound, whether none was there to be handed it, the one handed it did not read it, or the
 * member may no longer read it; it stays on the board unread, a session it was handed may still hold
 * it to read later, as one whose user took back the turn it came in does, and it reaches the
 * member's next session that may read it unsent; a plain post again is a second message, and one with the same `--id` is the
 * same message; and a later read means it was read after all.
 *
 * @param {'working' | 'listening' | 'deaf' | 'offline'} state
 * @returns {string}
 */
export function meaningOfUndeliverable(state) {
  return `No session of the member was in reach to read this message for the board's bound while the member was ${state}: it stays on the board unread, a session it was handed may still hold it and read it later, and it reaches the member's next session or run that may read it, without being sent again; posting it again makes a second message the member will read as well, while posting it with the same --id is the same message and changes nothing; and a read recorded later means it was read after all.`;
}

/**
 * A post as the board hands it to its recipient: its id, sender, thread and text, and what the board
 * verified its sender by.
 *
 * @param {Post} post
 * @returns {{ id: BoardId, from: MemberId, thread: BoardId, text: string, verifiedBy: string }}
 */
export function handedMessage({ id, from, thread, text, verifiedBy }) {
  return { id, from, thread, text, verifiedBy };
}

/**
 * The serialised form of a record that adapters store and exchange: one line of JSON, member ids
 * written as text.
 *
 * @param {Post | Fact} record
 * @returns {string}
 */
export function serialiseRecord(record) {
  return JSON.stringify(record);
}

/**
 * Reads one serialised record back, refusing anything `newPost` or `newFact` would not have made.
 *
 * @param {string} line
 * @returns {Post | Fact}
 * @throws {BoardRefusal} as `recordFromJson`, and `bad-record` for text that is not JSON
 */
export function parseRecord(line) {
  let plain;
  try {
    plain = JSON.parse(line);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a record is one line of JSON: ${error.message}`);
  }
  return recordFromJson(plain);
}

/**
 * Reads one record from the value its serialised line parses to.
 *
 * @param {unknown} plain
 * @returns {Post | Fact}
 * @throws {BoardRefusal} `bad-record` for anything but one record of a known kind with exactly its
 *   fields, a fact's being those of its own kind, a message id that is not a ULID, a fact whose id is
 *   not its message's id and kind, or an undeliverable fact whose state no member can be in;
 *   `bad-fact` for a `fact` of text that names no kind in `FACT_KINDS`; `bad-member` for a malformed
 *   member id
 */
export function recordFromJson(plain) {
  return checkedRecord(plain);
}

/**
 * Reads the post a board holds as the message `held` names. A whole record that is another message's
 * is no record of this one, so it is refused as any other damage is.
 *
 * @param {string} text
 * @param {{ id: BoardId, from?: MemberId, to?: MemberId }} held whose post it is held as, as far as the board knows it
 * @returns {Post}
 * @throws {BoardRefusal} as `parseRecord`, and `bad-record` for any other record
 */
export function parsePostOf(text, { id, from, to }) {
  const post = parseRecord(text);
  if (post.kind !== 'post' || !post.id.equals(id) || from?.equals(post.from) === false || to?.equals(post.to) === false) {
    throw new BoardRefusal('bad-record', `the record held as the post of ${id} is another's`);
  }
  return post;
}

/**
 * Reads the fact a board holds as `kind` of the message `id`.
 *
 * @param {string} text
 * @param {{ id: BoardId, kind: string }} held
 * @returns {Fact}
 * @throws {BoardRefusal} as `parseRecord`, and `bad-record` for any other record
 */
export function parseFactOf(text, { id, kind }) {
  const fact = parseRecord(text);
  if (fact.kind !== 'fact' || fact.fact !== kind || !fact.about.equals(id)) throw new BoardRefusal('bad-record', `the record held as the ${kind} fact of ${id} is another's`);
  return fact;
}

function checkedRecord(plain) {
  const fields = kinded(plain, { key: 'kind', kinds: { post: POST_FIELDS, fact: factFieldsOf(plain) } }, REFUSAL);
  if (fields.kind === 'post' && !VERIFIED_BY.includes(fields.verifiedBy)) {
    throw new BoardRefusal('bad-record', `a post's sender is verified by ${VERIFIED_BY.join(', ')}, not ${JSON.stringify(fields.verifiedBy)}`);
  }
  if (fields.kind === 'fact' && !FACT_KINDS.includes(fields.fact)) {
    throw new BoardRefusal('bad-fact', `a fact is ${FACT_KINDS.join(', ')}, not ${JSON.stringify(fields.fact)}`);
  }
  if ('state' in fields && !Object.hasOwn(STATE_MEANINGS, fields.state)) {
    throw new BoardRefusal('bad-record', `a fact's state is ${Object.keys(STATE_MEANINGS).join(', ')}, not ${JSON.stringify(fields.state)}`);
  }
  for (const name of MEMBER_FIELDS.filter((field) => field in fields)) fields[name] = MemberId.parse(fields[name]);
  for (const name of BOARD_ID_FIELDS.filter((field) => field in fields && !(fields.kind === 'fact' && field === 'id'))) fields[name] = BoardId.parse(fields[name]);
  if (fields.kind === 'fact' && fields.id !== fields.about.factId(fields.fact)) {
    throw new BoardRefusal('bad-record', `a fact's id is its message's id and its kind, ${fields.about.factId(fields.fact)}, not ${JSON.stringify(fields.id)}`);
  }
  return Object.freeze(fields);
}

/** The fields a fact of the kind `plain` names carries; those every fact carries where it names no kind, so its kind is refused as `bad-fact`. */
function factFieldsOf(plain) {
  const named = typeof plain?.fact === 'string' && Object.hasOwn(FACTS, plain.fact);
  return named ? { ...FACT_FIELDS, ...FACTS[plain.fact].fields } : FACT_FIELDS;
}

function parentThread(replyTo, threadOf) {
  const thread = threadOf(replyTo);
  if (thread === undefined) {
    throw new BoardRefusal('unknown-parent', `the post ${JSON.stringify(replyTo)} this replies to is not on the board`);
  }
  return thread;
}

function refuseMalformedBeforeParentLookup(post) {
  checkedRecord({ ...post, thread: post.id });
}

function boardIdAsText(value) {
  return requireBoardId(value).toString();
}

function memberIdAsText(value) {
  return requireMemberId(value).toString();
}
