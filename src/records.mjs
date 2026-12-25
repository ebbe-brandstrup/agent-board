import { isAbsolutePath, MAX_PATH_LENGTH } from './absolute-path.mjs';
import { BoardId, requireBoardId } from './ids.mjs';
import { MemberId, requireMemberId } from './member-id.mjs';
import { postFields } from './post-fields.mjs';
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
  fact: 'The fact is recorded once a forwarder takes the request, unless it refuses it, and need not be asked for again; where it stays unrecorded, tell whoever runs the board.',
  post: 'The post is delivered once a forwarder takes it, unless it refuses it, and need not be posted again: posting it again makes a second message, unless --id gives its id. `board facts` shows it `delivered` once it is; where it stays undelivered, tell whoever runs the board.',
  read: 'The read is recorded once a forwarder takes it, unless it refuses it, and need not be asked for again. `board facts` shows the message `read` once it is; where it stays unread, tell whoever runs the board.',
});

/**
 * The kinds of fact a post has at most once, each with the fields its record carries beside
 * those every fact carries, and, for a kind its sender must act on, what it means. A fact that carries
 * nothing more is answered by its time alone (`factAnswer`).
 */
const FACTS = Object.freeze({
  delivered: { fields: {} },
  read: { fields: {} },
  answered: { fields: {} },
  undeliverable: { fields: { state: 'text', since: 'time?' }, means: ({ state }) => meaningOfUndeliverable(state) },
});

/** The kinds of fact a post has at most once. */
export const FACT_KINDS = Object.freeze(Object.keys(FACTS));

/**
 * The kinds of fact that can happen to one thing again, each with the fields it takes besides those
 * every fact has. `filed` is about a post and says which thread it is in from then on. The others are
 * about a thread, named by its first post's id: `placed` says which project and effort it belongs to,
 * at least one of them, and `finished` and `reopened` are its member's own word on it.
 */
export const RECURRING_FACTS = Object.freeze({
  filed: Object.freeze({ thread: 'text' }),
  placed: Object.freeze({ project: 'line?', effort: 'line?' }),
  finished: Object.freeze({}),
  reopened: Object.freeze({}),
});

/** Every field some kind of fact carries beside those every fact of its sort carries, each once, by name. */
export const CARRIED_FIELDS = Object.freeze([...new Set([...Object.values(FACTS).map(({ fields }) => fields), ...Object.values(RECURRING_FACTS)].flatMap(Object.keys))]);

/**
 * What the board verified a post's sender by, recorded with the post by the forwarder that decides it:
 * the operating-system user that owns the sender's outbox, which the grants name for it; the sender's
 * credential, the only one the server lets write its requests; nothing beyond the grants, which
 * take any outbox in the member's folder as the member's; or nothing but the word of the member that
 * recorded the post, which the post names.
 */
export const VERIFIED_BY = Object.freeze(['os-user', 'credential', 'grants-alone', 'recorded']);

/**
 * How a post made from a session's turn came to be in its thread: the agent named the thread, the
 * rule for a turn it said nothing about chose it, or nothing tied the post to any thread.
 */
export const FILED_BY = Object.freeze(['agent', 'default', 'unfiled', 'aside']);

/** What a post may carry that its recipient is shown beside its text: what it is for, and its sender's own fields. */
const CARRIED_BY_A_POST = ['project', 'effort', 'fields'];

/** The serialised fields of each kind of record, besides `kind`, and besides those a recurring fact adds. */
const POST = {
  id: 'text', from: 'text', to: 'text', text: 'string', verifiedBy: 'text', thread: 'text', at: 'time', replyTo: 'text?',
  recordedBy: 'text?', project: 'line?', effort: 'line?', fields: 'object?', attachments: 'list?', filedBy: 'text?',
};
const FACT = { id: 'text', fact: 'text', about: 'text', by: 'text', at: 'time' };
const NUMBERED = { ...FACT, number: 'positive-integer' };
/** A number from 1 on, as `factKey` writes one. */
const NUMBER = /^[1-9]\d*$/;
const MEMBER_FIELDS = ['from', 'to', 'by', 'recordedBy'];
const REFUSAL = { code: 'bad-record', what: 'a record' };

/**
 * @typedef {'os-user' | 'credential' | 'grants-alone' | 'recorded'} VerifiedBy
 * @typedef {Readonly<{ kind: 'post', id: BoardId, from: MemberId, to: MemberId, text: string,
 *   verifiedBy: VerifiedBy, thread: BoardId, at: string, replyTo?: BoardId, recordedBy?: MemberId,
 *   project?: string, effort?: string, fields?: import('./post-fields.mjs').PostFields,
 *   attachments?: readonly string[], filedBy?: 'agent' | 'default' | 'unfiled' | 'aside' }>} Post
 * @typedef {Readonly<{ kind: 'fact', id: string, fact: 'delivered' | 'read' | 'answered' | 'undeliverable',
 *   about: BoardId, by: MemberId, at: string, state?: string, since?: string }>} Fact a fact's `id` is
 *   `about.factId(fact)`; `state` and `since` are an undeliverable fact's alone
 * @typedef {Readonly<{ kind: 'fact', id: BoardId, number: number, fact: 'filed' | 'placed' | 'finished' | 'reopened',
 *   about: BoardId, by: MemberId, at: string, thread?: BoardId, project?: string, effort?: string }>} RecurringFact
 *   a fact in the log of the message it is about; `number` is its place there, from 1 on
 */

/**
 * Makes a post. It belongs to the thread it is given, else to its parent's where it is a reply
 * (`replyTo` given), and otherwise starts a thread whose id is its own id.
 *
 * @param {object} input
 * @param {BoardId} input.id the id its sender gave it
 * @param {MemberId} input.from
 * @param {MemberId} input.to
 * @param {string} input.text
 * @param {VerifiedBy} input.verifiedBy what the board verified its sender by, one of `VERIFIED_BY`
 * @param {MemberId} [input.recordedBy] the member that recorded it for its sender, given exactly
 *   where `verifiedBy` is `recorded`
 * @param {BoardId} [input.thread] the thread it is posted into; whether the board holds it, and
 *   whether the sender may post there, is the caller's to have settled
 * @param {BoardId} [input.replyTo] the id of the post this one answers
 * @param {unknown} [input.fields] the sender's own fields, as `postFields` takes them
 * @param {{ project?: string, effort?: string }} [input.stamp] what the grants say the post is for,
 *   each a short line (`isShortLine`)
 * @param {string[]} [input.attachments] the absolute path of each file sent with it, as its
 *   recipient sees it, at least one
 * @param {'agent' | 'default' | 'unfiled' | 'aside'} [input.filedBy] how a post made from a turn was filed,
 *   one of `FILED_BY`
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {(id: BoardId) => BoardId | undefined} input.threadOf the thread of a known post, or
 *   undefined for an id the board does not hold
 * @returns {Post}
 * @throws {BoardRefusal} `bad-member` for a sender, recipient or recorder that is not a `MemberId`;
 *   `bad-field` for fields `postFields` refuses; `bad-record` for an id, `thread` or `replyTo` that is
 *   not a `BoardId`, a `verifiedBy` not in `VERIFIED_BY`, or any other malformed field;
 *   `unknown-parent` when `threadOf` does not know a well-formed `replyTo`, a given thread or not
 */
export function newPost({ id, from, to, text, verifiedBy, recordedBy, thread, replyTo, fields, stamp = {}, attachments, filedBy, at, threadOf }) {
  const post = {
    kind: 'post', id: boardIdAsText(id), from: memberIdAsText(from), to: memberIdAsText(to), text, verifiedBy,
    recordedBy: whereGiven(recordedBy, memberIdAsText), replyTo: whereGiven(replyTo, boardIdAsText),
    project: stamp.project, effort: stamp.effort, fields, attachments, filedBy, at,
  };
  const given = whereGiven(thread, boardIdAsText);
  refuseMalformedBeforeParentLookup(post);
  const inherited = replyTo === undefined ? id : parentThread(replyTo, threadOf);
  return checkedRecord({ ...post, thread: given ?? boardIdAsText(inherited) });
}

/**
 * Makes a fact a post has once: a record that something happened to it. Its id is the post's id and the fact's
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
  refuseOtherKinds(fact, FACT_KINDS);
  return checkedRecord({ kind: 'fact', id: typeof fact === 'string' ? subject.factId(fact) : undefined, fact, about: subject.toString(), by: memberIdAsText(by), at, state, since });
}

/**
 * Makes a fact that can happen again, as a post is moved twice. Its id is given, so the same fact
 * sent twice is one fact, and two facts of one kind about one thing are two. Each message has one
 * log of them, numbered in the order the board recorded them, a thread's being its first post's. A
 * reader finds a fact by its message and its number, and two forwarders that decide at once give
 * one number twice, which the record takes once.
 *
 * @param {object} input
 * @param {BoardId} input.id the fact's own id
 * @param {number} input.number its place in its message's log, one past the last, from 1 on
 * @param {'filed' | 'placed' | 'finished' | 'reopened'} input.fact what happened, a key of `RECURRING_FACTS`
 * @param {BoardId} input.about the id of the post, or of the thread, it happened to
 * @param {MemberId} input.by the member that brought it about
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {BoardId} [input.thread] for `filed`, the thread the post is in from then on
 * @param {string} [input.project] for `placed`, a short line (`isShortLine`)
 * @param {string} [input.effort] for `placed`, a short line
 * @returns {RecurringFact}
 * @throws {BoardRefusal} `bad-member` for a `by` that is not a `MemberId`; `bad-fact` for text that
 *   names no recurring fact; `bad-record` for an id, `about` or `thread` that is not a `BoardId`, a
 *   field its kind does not take or lacks, a `placed` fact with neither project nor effort, or any
 *   other malformed field
 */
export function newRecurringFact({ id, number, fact, about, by, at, thread, project, effort }) {
  refuseOtherKinds(fact, Object.keys(RECURRING_FACTS));
  return checkedRecord({ kind: 'fact', id: boardIdAsText(id), fact, about: boardIdAsText(about), by: memberIdAsText(by), at, number, thread: whereGiven(thread, boardIdAsText), project, effort });
}

/**
 * What a board holds a fact under, beside its message: its kind for a fact a post has once, and its
 * number in the message's log for one that can happen again.
 *
 * @param {Fact | RecurringFact} fact
 * @returns {string} one `isFactKey` takes
 */
export function factKey({ fact, number }) {
  return number === undefined ? fact : String(number);
}

/** @param {unknown} key @returns {boolean} whether a fact can be held under `key` (`factKey`) */
export function isFactKey(key) {
  return typeof key === 'string' && (FACT_KINDS.includes(key) || NUMBER.test(key));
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
 * The fields a fact of `kind` carries beside those every fact of its sort carries, by name, as its
 * kind's row says: none for most kinds, `state` and `since` for an undeliverable fact.
 *
 * @param {string} kind one of `FACT_KINDS`, or a key of `RECURRING_FACTS`
 * @returns {string[]}
 */
export function carriedFields(kind) {
  return Object.keys(isRecurring(kind) ? RECURRING_FACTS[kind] : FACTS[kind].fields);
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
 * @param {'post' | 'read' | 'fact'} asked what the request asks for, `fact` standing for one that can happen again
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
 * Whether a post is settled for its recipient as it is recorded, so neither a receiver nor a listen
 * hands it over: its recipient recorded it, having had it already.
 *
 * @param {Post} post
 * @returns {boolean}
 */
export function isSettledAsRecorded({ to, recordedBy }) {
  return recordedBy?.equals(to) === true;
}

/**
 * A post as the board hands it to its recipient: its id, sender, thread and text, and what the board
 * verified its sender by, with whatever of `CARRIED_BY_A_POST` it has.
 *
 * @param {Post} post
 * @returns {{ id: BoardId, from: MemberId, thread: BoardId, text: string, verifiedBy: string, project?: string, effort?: string, fields?: object }}
 */
export function handedMessage({ id, from, thread, text, verifiedBy, ...rest }) {
  return { id, from, thread, text, verifiedBy, ...Object.fromEntries(CARRIED_BY_A_POST.filter((name) => rest[name] !== undefined).map((name) => [name, rest[name]])) };
}

/**
 * The serialised form of a record that adapters store and exchange: one line of JSON, member ids
 * written as text.
 *
 * @param {Post | Fact | RecurringFact} record
 * @returns {string}
 */
export function serialiseRecord(record) {
  return JSON.stringify(record);
}

/**
 * Reads one serialised record back, refusing anything `newPost`, `newFact` or `newRecurringFact` would not have made.
 *
 * @param {string} line
 * @returns {Post | Fact | RecurringFact}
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
 * @returns {Post | Fact | RecurringFact}
 * @throws {BoardRefusal} `bad-record` for anything but one record of a known kind with exactly its
 *   fields, a fact's being those of its own kind, a message id that is not a ULID, a recorded post
 *   that names no recorder or another post that names one, a fact a post has once whose id is not its
 *   message's id and kind, or an undeliverable fact whose state no member can be in; `bad-fact` for a
 *   `fact` of text that names no kind of fact; `bad-field` for a post's fields that `postFields`
 *   refuses; `bad-member` for a malformed member id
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
 * Reads the fact a board holds under `key` (`factKey`) of the message `id`.
 *
 * @param {string} text
 * @param {{ id: BoardId, key: string }} held
 * @returns {Fact | RecurringFact}
 * @throws {BoardRefusal} as `parseRecord`, and `bad-record` for any other record
 */
export function parseFactOf(text, { id, key }) {
  const fact = parseRecord(text);
  if (fact.kind !== 'fact' || factKey(fact) !== key || !fact.about.equals(id)) throw new BoardRefusal('bad-record', `the record held as the ${key} fact of ${id} is another's`);
  return fact;
}

function checkedRecord(plain) {
  const fields = kinded(plain, { key: 'kind', kinds: { post: POST, fact: factShape(plain?.fact) } }, REFUSAL);
  for (const name of MEMBER_FIELDS.filter((field) => field in fields)) fields[name] = MemberId.parse(fields[name]);
  return Object.freeze(fields.kind === 'post' ? checkedPost(fields) : checkedFact(fields));
}

/** The fields a fact of the kind given carries; those every fact carries where it names no kind, so its kind is refused as `bad-fact`. */
function factShape(fact) {
  if (isRecurring(fact)) return { ...NUMBERED, ...RECURRING_FACTS[fact] };
  return typeof fact === 'string' && Object.hasOwn(FACTS, fact) ? { ...FACT, ...FACTS[fact].fields } : FACT;
}

function isRecurring(fact) {
  return typeof fact === 'string' && Object.hasOwn(RECURRING_FACTS, fact);
}

function checkedPost(fields) {
  if (!VERIFIED_BY.includes(fields.verifiedBy)) refuseRecord(`a post's sender is verified by ${VERIFIED_BY.join(', ')}, not ${JSON.stringify(fields.verifiedBy)}`);
  if ((fields.verifiedBy === 'recorded') !== ('recordedBy' in fields)) refuseRecord('a post names the member that recorded it exactly where it is verified by "recorded"');
  if ('filedBy' in fields && !FILED_BY.includes(fields.filedBy)) refuseRecord(`a post is filed by ${FILED_BY.join(', ')}, not ${JSON.stringify(fields.filedBy)}`);
  if ('attachments' in fields) fields.attachments = checkedAttachments(fields.attachments);
  if ('fields' in fields) fields.fields = postFields(fields.fields);
  return withBoardIds(fields, ['id', 'thread', 'replyTo']);
}

function checkedAttachments(paths) {
  if (paths.length === 0 || !paths.every(isAbsolutePath)) refuseRecord(`a post's attachments are absolute paths, at least one, each one line of at most ${MAX_PATH_LENGTH} characters`);
  return Object.freeze([...paths]);
}

function checkedFact(fields) {
  if (isRecurring(fields.fact)) return checkedRecurringFact(fields);
  refuseOtherKinds(fields.fact, [...FACT_KINDS, ...Object.keys(RECURRING_FACTS)]);
  if ('state' in fields && !Object.hasOwn(STATE_MEANINGS, fields.state)) refuseRecord(`a fact's state is ${Object.keys(STATE_MEANINGS).join(', ')}, not ${JSON.stringify(fields.state)}`);
  withBoardIds(fields, ['about']);
  const id = fields.about.factId(fields.fact);
  if (fields.id !== id) refuseRecord(`a fact's id is its message's id and its kind, ${id}, not ${JSON.stringify(fields.id)}`);
  return fields;
}

function checkedRecurringFact(fields) {
  if (fields.fact === 'placed' && !('project' in fields) && !('effort' in fields)) refuseRecord('a thread is placed in a project, an effort or both');
  return withBoardIds(fields, ['id', 'about', 'thread']);
}

/** Refuses text that names none of `kinds`; a kind that is not text is left to the record's shape to refuse. */
function refuseOtherKinds(fact, kinds) {
  if (typeof fact === 'string' && !kinds.includes(fact)) throw new BoardRefusal('bad-fact', `a fact is ${kinds.join(', ')}, not ${JSON.stringify(fact)}`);
}

function withBoardIds(fields, names) {
  for (const name of names.filter((each) => each in fields)) fields[name] = BoardId.parse(fields[name]);
  return fields;
}

function refuseRecord(why) {
  throw new BoardRefusal('bad-record', why);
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

function whereGiven(value, read) {
  return value === undefined ? undefined : read(value);
}
