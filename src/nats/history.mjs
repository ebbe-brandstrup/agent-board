import { givenBeforeAnOlderCopy, Position } from '../position.mjs';
import { timeText } from '../time-forms.mjs';
import { listedRecord, refuseRecordsToAPoster } from '../listing.mjs';
import { boardNamed } from './form.mjs';
import { STREAM } from './layout.mjs';
import { itemOf } from './messages.mjs';
import { factFilters, mayPostUnder, postFilters } from './permissions.mjs';

/** The most records one read gives from each source, so a read's cost is bounded whatever the board's history. */
export const RECORDS_PER_SOURCE = 500;

/** How long a server of the board's has to hold a record another gave, and how long between two looks. */
const [CATCH_UP_MS, CATCH_UP_POLL_MS] = [1000, 50];

/**
 * The NATS board's `records`: the records a member's credential may read, listed one filter at a
 * time, each from its own place in `after`, a filter's place being the stream's sequence, which is
 * also the place each post is given with (`listedRecord`). Its filters are those its grants give it:
 * the posts to it and to each member whose inbox it may read, the posts from each member it may
 * read, itself included, and the facts about all of them. Each filter is listed in the stream's
 * order on its own, so a record one filter's listing missed is never passed over by another's, a
 * filter the credential is issued with later is read from its start, and one it no longer has keeps
 * its place in the position. The position's witness is when the server stored the last record each filter
 * gave, so each filter read says whether the stream still holds that record. Nobody can delete one, as the
 * board's stream takes no deletion.
 *
 * @param {object} client the member's client, with its `permissions`
 * @param {string | undefined} after a position `records` gave, undefined for the board's start
 * @returns {Promise<{ records: object[], position: string }>} each record, or the stand-in of the message
 *   it is of where it cannot be read (`itemOf`), which the position passes as it passes the others
 * @throws {BoardRefusal} `not-granted` for a member its credential lets post; `bad-position` for an
 *   `after` that is not a position's text, that another board gave, or that this one gave before an older
 *   copy of its stream was put back
 */
export async function readRecords(client, after) {
  refuseRecordsToAPoster(client.member, grantedToPost(client));
  const position = Position.parse(after, await boardNamed(client));
  const sources = [...postFilters(client.permissions), ...factFilters(client.permissions)];
  const read = [];
  for (const filter of sources) read.push([filter, await givenAfter(client, filter, position)]);
  const last = read.filter(([, stored]) => stored.length > 0).map(([filter, stored]) => [filter, stored.at(-1)]);
  const moved = new Map(last.map(([filter, { seq }]) => [filter, seq]));
  const storedAt = Object.fromEntries(last.map(([filter, { time }]) => [filter, timeText(time)]));
  return {
    records: read.flatMap(([, stored]) => stored.flatMap(listedItem)),
    position: position.movedTo(moved, storedAt).toString(),
  };
}

/** The next messages on `filter`, the listing beginning at the last one the position's reader was given, by which it is checked. */
async function givenAfter(client, filter, position) {
  const place = position.of(filter);
  if (place === 0) return client.list(STREAM, filter, { most: RECORDS_PER_SOURCE });
  const [lastGiven, ...since] = await listedFrom(client, filter, place);
  if (lastGiven?.seq !== place || timeText(lastGiven.time) !== position.witness[filter]) throw givenBeforeAnOlderCopy();
  return since;
}

/**
 * The messages on `filter` from `place` on, asked for again for `CATCH_UP_MS` while there are none: a stream
 * kept on several servers may be listed by one that does not hold yet what another gave.
 */
async function listedFrom(client, filter, place) {
  const { clock } = client;
  for (const deadline = clock.now() + CATCH_UP_MS; ;) {
    const stored = await client.list(STREAM, filter, { after: place - 1, most: RECORDS_PER_SOURCE + 1 });
    if (stored.length > 0 || clock.now() >= deadline) return stored;
    await clock.sleep(CATCH_UP_POLL_MS);
  }
}

/** @returns {object[]} the record a stored message is, with its sequence as its place (`listedRecord`), or none where it names no message */
function listedItem(stored) {
  const item = itemOf(stored);
  return item === undefined ? [] : [listedRecord(item, stored.seq)];
}

/** @returns {boolean} whether the member's credential was issued under grants that let it post to any member */
export function grantedToPost(client) {
  return mayPostUnder(client.permissions, client.member);
}
