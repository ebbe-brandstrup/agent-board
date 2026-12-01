import { Position } from '../position.mjs';
import { parseRecord } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { STREAM } from './layout.mjs';
import { factFilters, postFilters, readableFilters } from './permissions.mjs';

/** The most records one read gives from each source, so a read's cost is bounded whatever the board's history. */
export const RECORDS_PER_SOURCE = 500;

/**
 * The NATS board's `records`: the records a member's credential may read, listed one filter at a
 * time, each from its own place in `after`, a filter's place being the stream's sequence. Its
 * filters are those its grants give it: the posts to it and the facts about them, and the posts
 * from each member it may read, itself included, and the facts about them. Each filter is listed in
 * the stream's order on its own, so a record one filter's listing missed is never passed over by
 * another's, and a member the credential is issued to read later is read from its start.
 *
 * @param {object} client the member's client, with its `permissions`
 * @param {string | undefined} after a position `records` gave, undefined for the board's start
 * @returns {Promise<{ records: object[], position: string }>}
 * @throws {BoardRefusal} `not-granted` for a member its credential lets post; `bad-position` for an `after` that is not a position's text, or that has read
 *   from a source the reader no longer reads
 */
export async function readRecords(client, after) {
  const position = Position.parse(after);
  if (grantedToPost(client)) throw new BoardRefusal('not-granted', `${client.member} may post, and the board gives its records only to a member that posts nothing`);
  const sources = [...postFilters(client.permissions), ...factFilters(client.permissions)];
  position.refuseBeyond(sources);
  const read = [];
  for (const filter of sources) read.push([filter, await client.list(STREAM, filter, { after: position.of(filter), most: RECORDS_PER_SOURCE })]);
  const moved = new Map(read.filter(([, stored]) => stored.length > 0).map(([filter, stored]) => [filter, stored.at(-1).seq]));
  return {
    records: read.flatMap(([, stored]) => stored.map((one) => parseRecord(one.string()))),
    position: position.movedTo(moved, sources).toString(),
  };
}

/** @returns {boolean} whether the member's credential lets it post to any member: it may see a post from itself recorded */
export function grantedToPost(client) {
  return readableFilters(client.permissions, client.member).length > 0;
}
