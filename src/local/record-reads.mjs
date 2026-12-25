import { givenOr, readOr } from '../forwarder/faults-said.mjs';
import { BoardId } from '../ids.mjs';
import { MemberId } from '../member-id.mjs';
import { OUTCOME_KINDS } from '../outcomes.mjs';
import { recordedRefusal } from '../refusal.mjs';
import { heldFacts, heldLog, unreadableMessage } from '../unreadable.mjs';
import { orUnavailable } from './record-hold.mjs';
import { commitIn, isCommit, isNumbered, isOrdinal, lastCommitIn, ofCommit, ofCommitOrNone, ordinalIn } from './record-numbers.mjs';
import { countedCommits, factRow, isNamed, placesOf, postRow, refusalRow, sayUnknownMarks } from './record-rows.mjs';
import { threadsIn } from './record-threads.mjs';
import { PAGE_SIZE } from './views.mjs';

/** What is read of a post's row, and of a fact's, wherever its record is: whether its numbers are ones a record is kept under, beside who its message is between. */
const POST = `id, sender, recipient, record, ${isNumbered} AS numbered`;
const FACT = `about, kind, sender, recipient, record, ${isNumbered} AS numbered`;
const COMMIT = `${commitIn('recorded_in')} AS 'commit'`;

/**
 * What a publication of one commit reads (`publicationRows`). A head is read through the member's
 * outstanding posts and those settled after the commit, each by the index that holds just those, so
 * its cost follows what the member has outstanding, not its history.
 */
const PUBLICATION = {
  posts: `${ofCommitOrNone('recorded_in', (where) => `SELECT seq, ${POST}, ${COMMIT}, ${ordinalIn('sent_ordinal')} AS sent_ordinal, ${ordinalIn('received_ordinal')} AS received_ordinal,
    (left_unread_in IS NULL OR ${isCommit('left_unread_in')}) AS left_unread_known, (acknowledged_in IS NULL OR ${isCommit('acknowledged_in')}) AS acknowledged_known FROM posts WHERE ${where}`)} ORDER BY 1`,
  facts: `${ofCommitOrNone('recorded_in', (where) => `SELECT seq, ${FACT}, ${COMMIT}, ${ordinalIn('sender_ordinal')} AS sender_ordinal, ${ordinalIn('recipient_ordinal')} AS recipient_ordinal FROM facts WHERE ${where}`)} ORDER BY 1`,
  refusals: `${ofCommitOrNone('recorded_in', (where) => `SELECT owner, request, code, why, of_one_message, ${COMMIT}, ${isCommit('recorded_in')} AS numbered FROM refusals WHERE ${where}`)} ORDER BY 1, 2`,
  touched: `SELECT DISTINCT recipient FROM (${['recorded_in', 'acknowledged_in', 'left_unread_in'].map((column) => ofCommit(column, (where) => `SELECT recipient FROM posts WHERE ${where}`)).join(' UNION ALL ')}) ORDER BY recipient`,
  ...Object.fromEntries(Object.entries({ unread: ['left_unread_in', 'unread', 'left_unread_by'], unacknowledged: ['acknowledged_in', 'unacknowledged', 'acknowledged_by'] }).map(([name, [settled, outstanding, settledBy]]) => [
    name, `SELECT seq, id FROM posts INDEXED BY ${outstanding} WHERE recipient = ?1 AND ${settled} IS NULL AND ${commitIn('recorded_in')} <= ?2
    UNION ALL SELECT seq, id FROM posts INDEXED BY ${settledBy} WHERE recipient = ?1 AND ${settled} > ?2 AND ${commitIn(settled)} > ?2 AND ${commitIn('recorded_in')} <= ?2 ORDER BY seq`,
  ])),
};

/**
 * What a page of a source of a member's records reads, by the kind of record and the side of its
 * messages the member is on: the records whose ordinals in the source run from `?2` to `?3`,
 * recorded through commit `?4`, in their order.
 */
const PAGES = Object.fromEntries(['sender', 'recipient'].flatMap((of) => {
  const ordinal = { sender: ['sent_ordinal', 'sender_ordinal'], recipient: ['received_ordinal', 'recipient_ordinal'] }[of];
  const page = (table, named, column) => `SELECT seq, ${named}, ${COMMIT} FROM ${table}
    WHERE ${of} = ?1 AND ${column} BETWEEN ?2 AND ?3 AND ${isOrdinal(column)} AND ${commitIn('recorded_in')} <= ?4 ORDER BY ${column}`;
  return [
    [`posts ${of}`, page('posts', "id, 'post' AS kind", ordinal[0])],
    [`facts ${of}`, page('facts', 'about AS id, kind', ordinal[1])],
  ];
}));

/** The last commit, through one, that recorded a post to a member, a fact that takes one off its unread or an acknowledgement of one: the commit of its head then. */
const LAST_TOUCH = `SELECT MAX(touched) AS 'commit' FROM (${['recorded_in', 'acknowledged_in', 'left_unread_in'].map((column) => lastCommitIn(column, 'recipient = ?1')).join(' UNION ALL ')})`;

/** The posts after one and up to another, by `seq`, that hold no fact of the kinds given as a JSON array. */
const POSTED_BETWEEN = `SELECT id, sender, recipient FROM posts WHERE seq > ?1 AND seq <= ?2
  AND NOT EXISTS (SELECT 1 FROM facts WHERE facts.about = posts.id AND facts.kind IN (SELECT value FROM json_each(?3))) ORDER BY seq`;

/** The posts to a member that are unread, by the index that holds just those. */
const UNREAD_TO = 'SELECT id FROM posts INDEXED BY unread WHERE recipient = ? AND left_unread_in IS NULL ORDER BY seq';

/** Whether a post to or from a member was ever in a thread: posted there, or filed there, by the two indexes that hold just those. */
const HAD_POST_IN = `SELECT EXISTS (SELECT 1 FROM posts WHERE thread = ?1 AND (sender = ?2 OR recipient = ?2))
  OR EXISTS (SELECT 1 FROM facts WHERE thread = ?1 AND (sender = ?2 OR recipient = ?2)) AS had`;

/** The count of the board's commits, and the last commit it made a token for, which it does in the transaction that raises the count. */
const COUNT = 'SELECT number, typeof(number) AS kind, (SELECT MAX(number) FROM tokens) AS tokened FROM commits WHERE only = 1';

/**
 * @typedef {object} RecordStore the record's answers, each by key
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').Post | undefined} post throws
 *   `unreadableMessage` for one that cannot be read
 * @property {(id: import('../ids.mjs').BoardId) => { from?: object, to?: object, acknowledged: boolean } | undefined} addressed
 *   a post's sender and recipient, each where the record can say who it is, and whether its acknowledgement is recorded, read without its text
 * @property {(id: import('../ids.mjs').BoardId) => object} facts the facts a post has once (`heldFacts`)
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').RecurringFact[]} log a post's log
 *   (`heldLog`); throws `unreadableMessage` where one of it cannot be read
 * @property {(thread: import('../ids.mjs').BoardId, member: MemberId) => boolean} hadPostIn whether a post to
 *   or from the member was ever in the thread
 * @property {(owner: object, name: string) => import('../refusal.mjs').BoardRefusal | undefined} refusal
 * @property {() => number} commitNumber the number of the record's last commit, 0 for none: every
 *   decision that records something raises it, in the transaction that records the decision. Throws
 *   `bad-record` for a count that is not the record's own, since every commit is told by it
 * @property {(commit: number, options?: { headsAsOf?: number }) => PublishedCommit} publication what a
 *   publication of the commit numbered `commit` needs, its parts of one state of the record where it is
 *   read while the record is held (`whileHeld`), its heads those of the members it touched whose head
 *   is still the commit's as of `headsAsOf`, the commit itself where not given (`headCommit`)
 * @property {(source: { records: 'posts' | 'facts', of: 'sender' | 'recipient', member: MemberId }, page: number, commit: number) => { seq: number, id: string, kind: string, commit: number }[]} sourcePage
 *   the records of page `page` of one source of a member's records, the ordinals `page * PAGE_SIZE` on
 *   for a page, recorded through `commit`, in their order, each with the commit that recorded it; none
 *   whose message or kind the record cannot say
 * @property {(commit: number) => string | undefined} commitToken the token the record made for the
 *   commit numbered `commit` as it made it, and for commit 0 the one it made as it was made itself;
 *   undefined for a commit it does not hold
 * @property {(member: MemberId, commit: number) => number} headCommit the commit of the member's
 *   head as of `commit`: the last, through it, that recorded a post to the member, a fact that takes one
 *   off its unread or an acknowledgement of one; 0 for none
 * @property {(member: MemberId) => import('../ids.mjs').BoardId[]} unreadTo the ids of the posts to the
 *   member that are unread, oldest first, read without their text; none whose id the record cannot say
 * @property {(after: number) => { posts: { id: import('../ids.mjs').BoardId, to?: MemberId }[], last: number }} postedSince
 *   the posts recorded after the one numbered `after`, oldest first, that hold no fact of `OUTCOME_KINDS`,
 *   each with its recipient where its row names one that can be read, and the number of the last post
 *   the record holds, which a later look starts after; none whose id the record cannot say
 * @property {() => void} available throws `RecordUnavailable` where another connection holds the
 *   record now, and reads nothing else: the cheapest look at whether a pass can read it
 * @property {() => void} close
 *
 * @typedef {object} PublishedCommit what one commit of the record changed, each part in record order,
 *   as far as it can be read: a row that does not say what it is of is left out, and one whose text is
 *   not the record it should be, or whose commit is none the board has, is there without its text
 * @property {number} commit
 * @property {string} token the token the record made for the commit (`commitToken`)
 * @property {{ seq: number, commit: number, id: string, kind: 'post', sender?: MemberId, recipient?: MemberId, text?: string, ordinals: { sender?: number, recipient?: number } }[]} posts
 *   the posts it recorded, each with its text as the record holds it and its ordinals in its sender's
 *   and its recipient's posts
 * @property {{ seq: number, commit: number, id: string, kind: string, sender?: MemberId, recipient?: MemberId, text?: string, ordinals: { sender?: number, recipient?: number } }[]} facts
 *   the facts it recorded, each with its message's sender and recipient and its ordinals in the facts
 *   about each's posts
 * @property {{ owner: MemberId, request: string, commit: number, code: string, why: string, ofOneMessage: boolean }[]} refusals the refusals it
 *   recorded, each with whether it is of the one message asked about
 * @property {{ member: MemberId, unread: string[], unacknowledged: string[] }[]} heads the head, as of
 *   the commit, of each member to whom the commit recorded a post, an acknowledgement of one or a fact
 *   that takes one off its unread: the ids of its unread and of its unacknowledged posts, oldest first
 * @property {{ member: MemberId, label: string, text: string }[]} threads the entries, as of `headsAsOf`, of each
 *   thread the commit changed that no later commit up to it did (`threadsIn`)
 * @property {{ thread: import('../ids.mjs').BoardId, id: import('../ids.mjs').BoardId, place: number }[]} joined each post the commit put in a thread
 */

/**
 * The answers of the record `database` holds. What a row holds may be anything, so each is read as
 * `record-rows.mjs` reads it: whatever cannot be read is said to `sayFault`, and fails no answer but the
 * one that needs it.
 *
 * @param {object} database
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault
 * @returns {RecordStore}
 */
export function readerOf(database, sayFault) {
  const prepared = (sql) => statementOf(database, sql);
  const statements = {
    post: prepared(`SELECT ${POST} FROM posts WHERE id = ?`),
    addressed: prepared('SELECT id, sender, recipient, acknowledged_in IS NOT NULL AS acknowledged FROM posts WHERE id = ?'),
    facts: prepared(`SELECT ${FACT} FROM facts WHERE about = ?`),
    refusal: prepared(`SELECT code, why, of_one_message, ${isCommit('recorded_in')} AS numbered FROM refusals WHERE owner = ? AND request = ?`),
    count: prepared(COUNT),
    available: prepared('SELECT 1 FROM refusals LIMIT 1'),
    publication: Object.fromEntries(Object.entries(PUBLICATION).map(([name, sql]) => [name, prepared(sql)])),
    pages: Object.fromEntries(Object.entries(PAGES).map(([name, sql]) => [name, prepared(sql)])),
    lastTouch: prepared(LAST_TOUCH),
    token: prepared('SELECT token FROM tokens WHERE number = ?'),
    lastPost: prepared('SELECT COALESCE(MAX(seq), 0) AS seq FROM posts'),
    postedBetween: prepared(POSTED_BETWEEN),
    hadPostIn: prepared(HAD_POST_IN),
    unreadTo: prepared(UNREAD_TO),
  };
  const threads = threadsIn(prepared, sayFault);
  const headCommit = (member, commit) => orUnavailable(() => statements.lastTouch.get(member.toString(), commit)).commit ?? 0;
  const rowOf = (statement, id) => orUnavailable(() => statement.get(id.toString()));
  const post = (id) => {
    const row = rowOf(statements.post, id);
    return row === undefined ? undefined : givenOr(postRow(row, sayFault).read, () => unreadableMessage(id));
  };
  const heldAbout = (id) => orUnavailable(() => statements.facts.all(id.toString())).filter((row) => isNamed(row.about, row.kind, sayFault))
    .map((row) => [row.kind, () => givenOr(factRow(row, sayFault).read, () => unreadableMessage(id))]);
  return {
    available: () => {
      orUnavailable(() => statements.available.get());
    },
    post,
    facts: (id) => heldFacts(heldAbout(id)),
    log: (id) => heldLog(heldAbout(id)),
    hadPostIn: (thread, member) => orUnavailable(() => statements.hadPostIn.get(thread.toString(), member.toString())).had === 1,
    refusal: (owner, name) => {
      const row = orUnavailable(() => statements.refusal.get(owner.toString(), name));
      return row === undefined ? undefined : recordedRefusal(refusalRow({ owner: owner.toString(), request: name, ...row }, sayFault));
    },
    commitNumber: () => countedCommits(orUnavailable(() => statements.count.get())),
    commitToken: (commit) => orUnavailable(() => statements.token.get(commit))?.token,
    sourcePage: ({ records, of, member }, page, commit) => orUnavailable(() => statements.pages[`${records} ${of}`].all(member.toString(), page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1, commit))
      .filter(({ id, kind }) => isNamed(id, kind, sayFault)),
    headCommit,
    publication: (commit, { headsAsOf = commit } = {}) => orUnavailable(() => ({
      ...publicationRows(statements, commit, sayFault, (member) => headsAsOf === commit || headCommit(member, headsAsOf) === commit),
      threads: headsAsOf < commit ? [] : threads.entries(commit, headsAsOf),
      joined: threads.joined(commit),
    })),
    addressed: (id) => {
      const row = rowOf(statements.addressed, id);
      if (row === undefined) return undefined;
      const { sender, recipient } = postRow(row, sayFault);
      return { from: sender, to: recipient, acknowledged: row.acknowledged === 1 };
    },
    postedSince: (after) => {
      const last = orUnavailable(() => statements.lastPost.get()).seq;
      const rows = orUnavailable(() => statements.postedBetween.all(after, last, JSON.stringify(OUTCOME_KINDS))).filter(({ id }) => isNamed(id, 'post', sayFault));
      return { posts: rows.map((row) => ({ id: BoardId.parse(row.id), to: postRow(row, sayFault).recipient })), last };
    },
    unreadTo: (member) => orUnavailable(() => statements.unreadTo.all(member.toString())).filter(({ id }) => isNamed(id, 'post', sayFault)).map(({ id }) => BoardId.parse(id)),
    close: () => database.close(),
  };
}

/** What the commit numbered `commit` changed, and every record whose commit is out of the board's range (`ofCommitOrNone`). */
function publicationRows({ publication: statements, token }, commit, sayFault, headKept) {
  const named = (rows, nameOf) => rows.filter((row) => isNamed(...nameOf(row), sayFault));
  const postsIn = (rows) => named(rows, ({ id }) => [id, 'post']);
  const outstanding = (statement, member) => postsIn(statement.all(member.toString(), commit)).map(({ id }) => id);
  const touched = statements.touched.all(commit).map(({ recipient }) => readOr('a recipient in the posts', () => MemberId.parse(recipient), sayFault).value);
  return {
    commit,
    token: token.get(commit)?.token,
    posts: postsIn(statements.posts.all(commit)).map((row) => publishedPost(row, sayFault)),
    facts: named(statements.facts.all(commit), ({ about, kind }) => [about, kind]).map((row) => publishedFact(row, sayFault)),
    refusals: statements.refusals.all(commit).map((row) => publishedRefusal(row, sayFault)).filter((refusal) => refusal !== undefined),
    heads: touched.filter((member) => member !== undefined && headKept(member))
      .map((member) => ({ member, unread: outstanding(statements.unread, member), unacknowledged: outstanding(statements.unacknowledged, member) })),
  };
}

function publishedRefusal(row, sayFault) {
  const refusal = refusalRow(row, sayFault);
  return refusal && { ...refusal, commit: row.commit };
}

function publishedPost(row, sayFault) {
  sayUnknownMarks(row, sayFault);
  const ordinals = placesOf(`the post ${row.id}`, { sender: row.sent_ordinal, recipient: row.received_ordinal }, sayFault);
  return { seq: row.seq, commit: row.commit, id: row.id, kind: 'post', ...publishedRow(postRow(row, sayFault), row), ordinals };
}

function publishedFact(row, sayFault) {
  const ordinals = placesOf(`the ${row.kind} fact of ${row.about}`, { sender: row.sender_ordinal, recipient: row.recipient_ordinal }, sayFault);
  return { seq: row.seq, commit: row.commit, id: row.about, kind: row.kind, ...publishedRow(factRow(row, sayFault), row), ordinals };
}

/** Who a row's message is between, and its text where that is the record it should be. */
const publishedRow = ({ sender, recipient, read }, { record }) => ({ sender, recipient, text: read.error === undefined ? record : undefined });

/**
 * A statement whose rows give every number as a JavaScript number. The library refuses a whole result
 * for one integer past what a number holds exactly, so integers are read as `BigInt` and made numbers
 * here, one too large losing its last digits rather than failing the rows beside it.
 */
function statementOf(database, sql) {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return {
    get: (...keys) => numbered(statement.get(...keys)),
    all: (...keys) => statement.all(...keys).map(numbered),
  };
}

const numbered = (row) => row && Object.fromEntries(Object.entries(row).map(([name, value]) => [name, typeof value === 'bigint' ? Number(value) : value]));
