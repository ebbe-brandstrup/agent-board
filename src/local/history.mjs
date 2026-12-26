import { mayPostAny, mayRead, mayReadInbox, refuseUnlessDefined } from '../grants.mjs';
import { MemberId } from '../member-id.mjs';
import { givenBeforeAnOlderCopy, Position } from '../position.mjs';
import { listedRecord, refuseRecordsToAPoster } from '../listing.mjs';
import { readGrants } from './grants-folder.mjs';
import { readViews } from './view-reads.mjs';

/** The most records one read gives from each source, so a read's cost is bounded whatever the board's history. */
export const RECORDS_PER_SOURCE = 500;

/**
 * The local board's `records`: the records a reader may read, read from the board's published views
 * (`view-reads.mjs`) one source at a time, through one publication mark, each source from its own
 * place in `after`. A reader's sources are the posts to each member whose inbox the grants let it read
 * and the posts from each member whose posts they let it read, itself among both, and the facts about
 * those posts. A source's place is the record's own order for its kind of record, its `seq`, which is
 * also the place each post is given with (`listedRecord`). So a member the grants let it read later is
 * read from its start, and one they stop letting it read, for a while or for good, keeps its place in
 * the position. The position's witness is the commit it was read through, by the record's token for it: a
 * record that holds that commit by that token holds every record given up to it.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {import('../member-id.mjs').MemberId} reader
 * @param {string | undefined} after a position `records` gave, undefined for the board's start
 * @returns {Promise<{ records: object[], position: string }>}
 * @throws {BoardRefusal} `not-granted` for a reader the grants do not define or let post;
 *   `bad-position` for an `after` that is not a position's text, that another board gave, or that this one
 *   gave before an older copy of its record was put back
 */
export async function readRecords(folder, reader, after) {
  const grants = await readGrants(folder.grants);
  refuseUnlessDefined(grants, reader);
  refuseRecordsToAPoster(reader, mayPostAny(grants, reader));
  const sources = sourcesOf(grants, reader);
  const { position, read, witness } = await readViews(folder, async (views) => {
    const position = Position.parse(after, views.mark.board);
    if (!position.isTheStart && !(await views.isOfThisHistory(position.witness))) throw givenBeforeAnOlderCopy();
    const bySource = [];
    for (const source of sources) bySource.push([source.key, await views.recordsAfter(source, position.of(source.key), RECORDS_PER_SOURCE)]);
    return { position, read: bySource, witness: { commit: views.mark.commit, token: views.mark.token } };
  });
  const moved = new Map(read.filter(([, rows]) => rows.length > 0).map(([key, rows]) => [key, rows.at(-1).seq]));
  return {
    records: read.flatMap(([, rows]) => rows.map(({ seq, record }) => listedRecord(record, seq))),
    position: position.movedTo(moved, witness).toString(),
  };
}

/** @returns {Promise<boolean>} whether the grants let `member` post to any member */
export async function grantedToPost(folder, member) {
  return mayPostAny(await readGrants(folder.grants), member);
}

function sourcesOf(grants, reader) {
  const defined = [...grants.members.keys()].map((id) => MemberId.parse(id));
  const sources = [
    ...defined.filter((member) => mayReadInbox(grants, reader, member)).map((member) => ({ of: 'recipient', member, named: `to ${member}` })),
    ...defined.filter((member) => mayRead(grants, reader, member)).map((member) => ({ of: 'sender', member, named: `from ${member}` })),
  ];
  return sources.flatMap(({ of, member, named }) => ['posts', 'facts'].map((records) => ({ records, of, member, key: `${records} ${named}` })));
}
