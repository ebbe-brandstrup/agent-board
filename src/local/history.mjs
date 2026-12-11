import { mayPostAny, mayRead, refuseUnlessDefined } from '../grants.mjs';
import { MemberId } from '../member-id.mjs';
import { Position } from '../position.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { readGrants } from './grants-folder.mjs';
import { answerFromRecord } from './record-reads.mjs';

/** The most records one read gives from each source, so a read's cost is bounded whatever the board's history. */
export const RECORDS_PER_SOURCE = 500;

/**
 * The local board's `records`: the records a reader may read, read from the record one source at a
 * time, each source from its own place in `after`. A reader's sources are the posts to it and the
 * facts about them, and, for each member the grants let it read, itself included, the posts that
 * member sent and the facts about them. A source's place is the record's own order for its kind of
 * record, so a member the grants let it read later is read from its start, and one they stop
 * letting it read, for a while or for good, keeps its place in the position.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {import('../member-id.mjs').MemberId} reader
 * @param {string | undefined} after a position `records` gave, undefined for the board's start
 * @param {{ timing: import('../timing.mjs').Timing, starter: { ensure: () => Promise<boolean> } }} timingAndStarter
 *   the clock the wait for the record is made on, and the board's starter, as `answerFromRecord` takes them
 * @returns {Promise<{ records: object[], position: string }>}
 * @throws {BoardRefusal} `not-granted` for a reader the grants do not define or let post;
 *   `bad-position` for an `after` that is not a position's text; `no-board` where the record holds a
 *   decision a stopped forwarder left unfinished and no forwarder could be had
 */
export async function readRecords(folder, reader, after, timingAndStarter) {
  const position = Position.parse(after);
  const grants = await readGrants(folder.grants);
  refuseUnlessDefined(grants, reader);
  refuseWhereGrantedToPost(grants, reader);
  const sources = sourcesOf(grants, reader);
  const read = await answerFromRecord(folder, (record) => sources.map((source) => [source.key, record.recordsAfter(source, position.of(source.key), RECORDS_PER_SOURCE)]), timingAndStarter);
  const moved = new Map(read.filter(([, rows]) => rows.length > 0).map(([key, rows]) => [key, rows.at(-1).seq]));
  return {
    records: read.flatMap(([, rows]) => rows.map(({ record }) => record)),
    position: position.movedTo(moved).toString(),
  };
}

function refuseWhereGrantedToPost(grants, reader) {
  if (mayPostAny(grants, reader)) throw new BoardRefusal('not-granted', `${reader} may post, and the board gives its records only to a member that posts nothing`);
}

/** @returns {Promise<boolean>} whether the grants let `member` post to any member */
export async function grantedToPost(folder, member) {
  return mayPostAny(await readGrants(folder.grants), member);
}

function sourcesOf(grants, reader) {
  const readable = [...grants.members.keys()].map((id) => MemberId.parse(id)).filter((member) => mayRead(grants, reader, member));
  const sources = [{ of: 'recipient', member: reader, named: `to ${reader}` }, ...readable.map((member) => ({ of: 'sender', member, named: `from ${member}` }))];
  return sources.flatMap(({ of, member, named }) => ['posts', 'facts'].map((records) => ({ records, of, member, key: `${records} ${named}` })));
}
