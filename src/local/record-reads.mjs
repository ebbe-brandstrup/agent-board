import { facts, parseRecord } from '../records.mjs';
import { MemberId } from '../member-id.mjs';
import { recordedRefusal } from '../refusal.mjs';
import { orUnavailable } from './record-hold.mjs';
import { PAGE_SIZE } from './views.mjs';

/**
 * What a publication of one commit reads (`publicationRows`). A head is read through the member's
 * outstanding posts and those settled after the commit, each by the index that holds just those, so
 * its cost follows what the member has outstanding, not its history.
 */
const PUBLICATION = {
  commit: 'SELECT number FROM commits WHERE only = 1',
  posts: 'SELECT seq, id, sender, recipient, record, sent_ordinal, received_ordinal FROM posts WHERE recorded_in = ? ORDER BY seq',
  facts: 'SELECT seq, about, kind, record, sender, recipient, sender_ordinal, recipient_ordinal FROM facts WHERE recorded_in = ? ORDER BY seq',
  refusals: 'SELECT owner, request, code, why, of_one_message FROM refusals WHERE recorded_in = ?1 ORDER BY owner, request',
  touched: `SELECT recipient FROM posts WHERE recorded_in = ?1 UNION SELECT recipient FROM posts WHERE acknowledged_in = ?1
    UNION SELECT recipient FROM posts WHERE read_in = ?1 ORDER BY recipient`,
  unread: `SELECT seq, id FROM posts INDEXED BY unread WHERE recipient = ?1 AND read_in IS NULL AND recorded_in <= ?2
    UNION ALL SELECT seq, id FROM posts INDEXED BY read_by WHERE recipient = ?1 AND read_in > ?2 AND recorded_in <= ?2 ORDER BY seq`,
  unacknowledged: `SELECT seq, id FROM posts INDEXED BY unacknowledged WHERE recipient = ?1 AND acknowledged_in IS NULL AND recorded_in <= ?2
    UNION ALL SELECT seq, id FROM posts INDEXED BY acknowledged_by WHERE recipient = ?1 AND acknowledged_in > ?2 AND recorded_in <= ?2 ORDER BY seq`,
};

/**
 * What a page of a source of a member's records reads, by the kind of record and the side of its
 * messages the member is on: the records whose ordinals in the source run from `?2` to `?3`,
 * recorded through commit `?4`, in their order.
 */
const PAGES = Object.fromEntries(['sender', 'recipient'].flatMap((of) => {
  const ordinal = { sender: ['sent_ordinal', 'sender_ordinal'], recipient: ['received_ordinal', 'recipient_ordinal'] }[of];
  return [
    [`posts ${of}`, `SELECT seq, id, 'post' AS kind, recorded_in AS 'commit' FROM posts WHERE ${of} = ?1 AND ${ordinal[0]} BETWEEN ?2 AND ?3 AND recorded_in <= ?4 ORDER BY ${ordinal[0]}`],
    [`facts ${of}`, `SELECT seq, about AS id, kind, recorded_in AS 'commit' FROM facts WHERE ${of} = ?1 AND ${ordinal[1]} BETWEEN ?2 AND ?3 AND recorded_in <= ?4 ORDER BY ${ordinal[1]}`],
  ];
}));

/** The last commit, through one, that recorded a post to a member, or a read or an acknowledgement of one: the commit of its head then. */
const LAST_TOUCH = `SELECT MAX(touched) AS 'commit' FROM (
  SELECT MAX(recorded_in) AS touched FROM posts WHERE recipient = ?1 AND recorded_in <= ?2
  UNION ALL SELECT MAX(acknowledged_in) FROM posts WHERE recipient = ?1 AND acknowledged_in <= ?2
  UNION ALL SELECT MAX(read_in) FROM posts WHERE recipient = ?1 AND read_in <= ?2)`;

/**
 * @typedef {object} RecordStore the record's answers, each by key
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').Post | undefined} post
 * @property {(id: import('../ids.mjs').BoardId) => { from: object, to: object, acknowledged: boolean } | undefined} addressed
 *   a post's sender and recipient, and whether its acknowledgement is recorded, read without its text
 * @property {(id: import('../ids.mjs').BoardId) => object} facts
 * @property {(owner: object, name: string) => import('../refusal.mjs').BoardRefusal | undefined} refusal
 * @property {() => number} commitNumber the number of the record's last commit, 0 for none: every
 *   decision that records something raises it, in the transaction that records the decision
 * @property {(commit: number, options?: { headsAsOf?: number }) => PublishedCommit} publication what a
 *   publication of the commit numbered `commit` needs, its parts of one state of the record where it is
 *   read while the record is held (`whileHeld`), its heads those of the members it touched whose head
 *   is still the commit's as of `headsAsOf`, the commit itself where not given (`headCommit`)
 * @property {(source: { records: 'posts' | 'facts', of: 'sender' | 'recipient', member: MemberId }, page: number, commit: number) => { seq: number, id: string, kind: string, commit: number }[]} sourcePage
 *   the records of page `page` of one source of a member's records, the ordinals `page * PAGE_SIZE` on
 *   for a page, recorded through `commit`, in their order, each with the commit that recorded it
 * @property {(commit: number) => string | undefined} commitToken the token the record made for the
 *   commit numbered `commit` as it made it, and for commit 0 the one it made as it was made itself;
 *   undefined for a commit it does not hold
 * @property {(member: MemberId, commit: number) => number} headCommit the commit of the member's
 *   head as of `commit`: the last, through it, that recorded a post to the member or a read or an
 *   acknowledgement of one; 0 for none
 * @property {() => void} available throws `RecordUnavailable` where another connection holds the
 *   record now, and reads nothing else: the cheapest look at whether a pass can read it
 * @property {() => void} close
 *
 * @typedef {object} PublishedCommit what one commit of the record changed, each part in record order
 * @property {number} commit
 * @property {string} token the token the record made for the commit (`commitToken`)
 * @property {{ seq: number, id: string, kind: 'post', sender: MemberId, recipient: MemberId, text: string, ordinals: { sender: number, recipient: number } }[]} posts
 *   the posts it recorded, each with its text as the record holds it and its ordinals in its sender's
 *   and its recipient's posts
 * @property {{ seq: number, id: string, kind: string, sender: MemberId, recipient: MemberId, text: string, ordinals: { sender: number, recipient: number } }[]} facts
 *   the facts it recorded, each with its message's sender and recipient and its ordinals in the facts
 *   about each's posts
 * @property {{ owner: MemberId, request: string, code: string, why: string, ofOneMessage: boolean }[]} refusals the refusals it
 *   recorded, each with whether it is of the one message asked about
 * @property {{ member: MemberId, unread: string[], unacknowledged: string[] }[]} heads the head, as of
 *   the commit, of each member the commit recorded a post to, or a read or acknowledgement of a post
 *   to: the ids of its unread and of its unacknowledged posts, oldest first
 */

/** @returns {RecordStore} the answers of the record `database` holds */
export function readerOf(database) {
  const statements = {
    post: database.prepare('SELECT record FROM posts WHERE id = ?'),
    addressed: database.prepare('SELECT sender, recipient, acknowledged_in IS NOT NULL AS acknowledged FROM posts WHERE id = ?'),
    facts: database.prepare('SELECT record FROM facts WHERE about = ?'),
    refusal: database.prepare('SELECT code, why, of_one_message FROM refusals WHERE owner = ? AND request = ?'),
    available: database.prepare('SELECT 1 FROM refusals LIMIT 1'),
    publication: Object.fromEntries(Object.entries(PUBLICATION).map(([name, sql]) => [name, database.prepare(sql)])),
    pages: Object.fromEntries(Object.entries(PAGES).map(([name, sql]) => [name, database.prepare(sql)])),
    lastTouch: database.prepare(LAST_TOUCH),
    token: database.prepare('SELECT token FROM tokens WHERE number = ?'),
  };
  const headCommit = (member, commit) => orUnavailable(() => statements.lastTouch.get(member.toString(), commit)).commit ?? 0;
  const read = (statement, ...keys) => orUnavailable(() => statement.all(...keys)).map(({ record }) => parseRecord(record));
  const post = (id) => read(statements.post, id.toString())[0];
  const factsOf = (id) => facts(read(statements.facts, id.toString()), id);
  return {
    available: () => {
      orUnavailable(() => statements.available.get());
    },
    post,
    facts: factsOf,
    refusal: (owner, name) => {
      const row = orUnavailable(() => statements.refusal.get(owner.toString(), name));
      return row === undefined ? undefined : recordedRefusal({ code: row.code, why: row.why, ofOneMessage: row.of_one_message === 1 });
    },
    commitNumber: () => orUnavailable(() => statements.publication.commit.get()).number,
    commitToken: (commit) => orUnavailable(() => statements.token.get(commit))?.token,
    sourcePage: ({ records, of, member }, page, commit) => orUnavailable(() => statements.pages[`${records} ${of}`].all(member.toString(), page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1, commit))
      .map(({ seq, id, kind, commit: recordedIn }) => ({ seq, id, kind, commit: recordedIn })),
    headCommit,
    publication: (commit, { headsAsOf = commit } = {}) => orUnavailable(() => publicationRows(statements, commit, (member) => headsAsOf === commit || headCommit(member, headsAsOf) === commit)),
    addressed: (id) => {
      const row = orUnavailable(() => statements.addressed.get(id.toString()));
      return row === undefined ? undefined : { from: MemberId.parse(row.sender), to: MemberId.parse(row.recipient), acknowledged: row.acknowledged === 1 };
    },
    close: () => database.close(),
  };
}

function publicationRows({ publication: statements, token }, commit, headKept) {
  const idsOf = (statement, member) => statement.all(member, commit).map(({ id }) => id);
  const addressed = (row) => ({ sender: MemberId.parse(row.sender), recipient: MemberId.parse(row.recipient) });
  return {
    commit,
    token: token.get(commit)?.token,
    posts: statements.posts.all(commit).map((row) => ({ seq: row.seq, id: row.id, kind: 'post', ...addressed(row), text: row.record, ordinals: { sender: row.sent_ordinal, recipient: row.received_ordinal } })),
    facts: statements.facts.all(commit).map((row) => ({ seq: row.seq, id: row.about, kind: row.kind, ...addressed(row), text: row.record, ordinals: { sender: row.sender_ordinal, recipient: row.recipient_ordinal } })),
    refusals: statements.refusals.all(commit).map((row) => ({ owner: MemberId.parse(row.owner), request: row.request, code: row.code, why: row.why, ofOneMessage: row.of_one_message === 1 })),
    heads: statements.touched.all(commit).filter(({ recipient }) => headKept(recipient)).map(({ recipient }) => ({
      member: MemberId.parse(recipient),
      unread: idsOf(statements.unread, recipient),
      unacknowledged: idsOf(statements.unacknowledged, recipient),
    })),
  };
}
