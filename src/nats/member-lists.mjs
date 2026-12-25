import { MemberId } from '../member-id.mjs';
import { memberListOf, parseMemberList, serialiseMemberList } from '../member-list.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { writtenOnRevision } from './key-revisions.mjs';
import { BUCKETS } from './layout.mjs';
import { textOf } from './stored-messages.mjs';
import { SUBJECTS } from './subjects.mjs';

const PREFIX = `$KV.${BUCKETS.addressable}.`;
/** What is kept for a member the grants no longer define, in the place of a list. */
const NO_LIST = '';

/** What a write whose answer never came is taken to have done: nothing known, so the next pass reads what is held. */
const unknown = async () => ({ text: undefined, revision: 0 });

/**
 * @typedef {Map<string, { text: string | undefined, revision: number }>} HeldLists the text each key of the
 *   `addressable` bucket holds and its revision, the text undefined where it cannot be read
 */

/**
 * The writes that bring the lists a board holds to what the grants give: one for each member whose list
 * differs from the one held, and one that holds no list for each member that has one and is defined no longer.
 *
 * @param {import('../grants.mjs').Grants} grants
 * @param {HeldLists} held
 * @returns {{ key: string, text: string, revision: number }[]} each on the revision held, 0 for a key that holds nothing
 */
export function listsToWrite(grants, held) {
  const given = new Map([...grants.members.keys()].map((id) => MemberId.parse(id)).map((member) => [SUBJECTS.memberKey(member), serialiseMemberList(memberListOf(grants, member))]));
  const dropped = [...held.keys()].filter((key) => !given.has(key)).map((key) => [key, NO_LIST]);
  return [...given, ...dropped]
    .filter(([key, text]) => held.get(key)?.text !== text)
    .map(([key, text]) => ({ key, text, revision: held.get(key)?.revision ?? 0 }));
}

/**
 * The lists a forwarder publishes for the board's members, over the passes of its run.
 *
 * - `follow(client)` reads what was written to the bucket since the last call, by any forwarder, so it
 *   costs one request where nothing was. A pass calls it before it reads the grants tables.
 * - `publish(client, grants, progressed)` writes what `listsToWrite` gives, each only where its key
 *   still holds what was read of it, and calls `progressed` after each.
 *
 * What is held is read before the tables, so a list written on what was read comes from tables at least
 * as new as those the held one came from. A forwarder that was paused between the two, or that runs
 * beside another, therefore never puts an older list in the place of a newer one: its write is refused,
 * and its next pass reads what came first.
 *
 * @returns {{ follow: (client: object) => Promise<void>, publish: (client: object, grants: import('../grants.mjs').Grants, progressed: () => Promise<void>) => Promise<void> }}
 */
export function publishedLists() {
  const held = new Map();
  let next = 1;
  return {
    follow: async (client) => {
      for (;;) {
        const entry = await client.first(`KV_${BUCKETS.addressable}`, `${PREFIX}>`, next);
        if (entry === null) return;
        next = entry.seq + 1;
        held.set(entry.subject.slice(PREFIX.length), { text: textOf(entry), revision: entry.seq });
      }
    },
    publish: async (client, grants, progressed) => {
      for (const write of listsToWrite(grants, held)) {
        await writtenOnRevision(client, { bucket: BUCKETS.addressable, ...write }, unknown);
        await progressed();
      }
    },
  };
}

/**
 * The list published for the member whose credential reached the board.
 *
 * @param {object} client a member's client
 * @returns {Promise<import('../member-list.mjs').ListedMember[]>}
 * @throws {BoardRefusal} `not-granted` where none is published for it; `bad-record` for one that cannot be read
 */
export async function publishedListFor(client) {
  const entry = await client.get(`KV_${BUCKETS.addressable}`, `${PREFIX}${SUBJECTS.memberKey(client.member)}`);
  const text = entry === null ? NO_LIST : textOf(entry);
  if (text === NO_LIST) throw new BoardRefusal('not-granted', `the board's forwarder has published no list for ${client.member}: the grants do not define it, or no forwarder has run since they did`);
  if (text === undefined) throw new BoardRefusal('bad-record', `the list published for ${client.member} cannot be read`);
  return parseMemberList(text);
}
