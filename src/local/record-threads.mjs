import { readOr } from '../forwarder/faults-said.mjs';
import { BoardId } from '../ids.mjs';
import { entriesOf } from '../thread-listing.mjs';
import { commitIn, isNumbered, ofCommit } from './record-numbers.mjs';
import { factRow, isNamed, postRow } from './record-rows.mjs';
import { endsUnread } from './record-schema.mjs';

/** The facts a thread is made of beside its posts: each that ends a post's being unread, and every fact in a post's log, whose kind is its number there. */
const OF_THREADS = `(${endsUnread('kind')} OR kind GLOB '[1-9]*')`;
const THROUGH = `${commitIn('recorded_in')} <= ?2`;
/** Every post that was ever in the thread `?1` through commit `?2`: posted there, or filed there. */
const EVER_IN = `SELECT id FROM posts WHERE thread = ?1 AND ${THROUGH} UNION SELECT about FROM facts WHERE thread = ?1 AND ${THROUGH}`;
/** Every post that commit `?1` recorded, or recorded a fact of `OF_THREADS` about. */
const TOLD_OF = `${ofCommit('recorded_in', (where) => `SELECT id FROM posts WHERE ${where}`)} UNION ${ofCommit('recorded_in', (where) => `SELECT about FROM facts WHERE ${OF_THREADS} AND (${where})`)}`;

/**
 * What a publication of one commit reads of threads. A record changes every thread its post was ever
 * in, so one rule says which: those holding a post the commit tells of (`TOLD_OF`).
 */
const THREADS = {
  touched: `WITH told(id) AS (${TOLD_OF}) SELECT thread FROM posts WHERE id IN told AND ${THROUGH}
    UNION SELECT thread FROM facts WHERE about IN told AND thread IS NOT NULL AND ${THROUGH} ORDER BY 1`,
  posts: `SELECT seq, id, sender, recipient, record, ${isNumbered} AS numbered, ${commitIn('recorded_in')} AS 'commit' FROM posts WHERE id IN (${EVER_IN}) AND ${THROUGH}`,
  facts: `SELECT seq, about, kind, sender, recipient, record, ${isNumbered} AS numbered, ${commitIn('recorded_in')} AS 'commit' FROM facts WHERE about IN (${EVER_IN}) AND ${OF_THREADS} AND ${THROUGH}`,
  joined: `${ofCommit('recorded_in', (where) => `SELECT thread, id, seq FROM posts WHERE ${where}`)}
    UNION ${ofCommit('recorded_in', (where) => `SELECT thread, about, (SELECT seq FROM posts WHERE id = about) FROM facts WHERE thread IS NOT NULL AND (${where})`)}`,
};

/**
 * What the local board's record says of threads for the publication of one commit.
 *
 * @param {(sql: string) => { all: (...keys: unknown[]) => object[] }} prepared a statement of the record
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault told of each row that cannot be read, which is left out
 * @returns {{ entries: (commit: number, asOf: number) => { member: import('../member-id.mjs').MemberId, label: string, text: string }[],
 *   joined: (commit: number) => { thread: BoardId, id: BoardId, place: number }[] }}
 *   - `entries`: the entries (`entriesOf`) of each thread `commit` changed and no commit after it, up to
 *     `asOf`, did, as of `asOf`;
 *   - `joined`: each post `commit` put in a thread, whether it was posted or filed there, with the
 *     post's own place in the record, 0 where the record holds no row of the post.
 */
export function threadsIn(prepared, sayFault) {
  const statements = Object.fromEntries(Object.entries(THREADS).map(([name, sql]) => [name, prepared(sql)]));
  const threadNamed = ({ thread }) => readOr('a thread named in the record', () => BoardId.parse(thread), sayFault).value;
  const entriesOfThread = (id, commit, asOf) => {
    const posts = statements.posts.all(id.toString(), asOf).filter((row) => isNamed(row.id, 'post', sayFault));
    const facts = statements.facts.all(id.toString(), asOf).filter((row) => isNamed(row.about, row.kind, sayFault));
    const isChangedLater = [...posts, ...facts].some((row) => row.commit > commit);
    return isChangedLater ? [] : entriesOf(id, [...posts.map((row) => heldPost(row, sayFault)), ...facts.map((row) => ({ place: row.seq, record: factRow(row, sayFault).read.value }))]);
  };
  return {
    entries: (commit, asOf) => statements.touched.all(commit, asOf).map(threadNamed).filter((id) => id !== undefined).flatMap((id) => entriesOfThread(id, commit, asOf)),
    joined: (commit) => statements.joined.all(commit).filter(({ id }) => isNamed(id, 'post', sayFault))
      .map((row) => ({ thread: threadNamed(row), id: BoardId.parse(row.id), place: row.seq ?? 0 })).filter(({ thread }) => thread !== undefined),
  };
}

function heldPost(row, sayFault) {
  const { sender, recipient, read } = postRow(row, sayFault);
  return { place: row.seq, address: { from: sender, to: recipient }, record: read.value };
}
