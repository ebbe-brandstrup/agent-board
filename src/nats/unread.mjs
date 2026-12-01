import { parseRecord } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { handedTo } from '../wake-record.mjs';
import { isLive } from './board-client.mjs';
import { BUCKETS, STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * The time a look that found a message may go on removing entries whose read the board holds before
 * it returns the message, so a steady stream of messages does not leave a growing backlog for every
 * look to pass again. A look that finds none removes them for the rest of its wait.
 */
const SETTLE_SHARE_MS = 50;

/**
 * A member's unread messages on the NATS board, as one connection looks for them.
 *
 * The `unread` bucket holds one entry per post, which the server copies from the board, so the
 * member's entries are its unread messages until a receiver removes one whose read the board holds.
 * Each look follows the member's entries for as long as it waits and no longer, so a change wakes
 * it without asking the server again, and the follow's view is free again once the look ends; it
 * looks once the server has nothing more of the member's entries pending for the follow, and
 * removes the entries of read messages it passed over. What a session's run was handed is read from
 * the member's wake record (`wake-records.mjs`) at each look.
 *
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member
 * @param {{ read: () => Promise<{ record: object }> }} wakes the member's wake record
 */
export function unreadOf(client, member, wakes) {
  const handedToRun = async (session) => handedTo((await wakes.read()).record, session);

  /**
   * The oldest unread message to the member not handed to `session`'s current run nor named in
   * `except`, waiting until `deadline` for one; undefined at the deadline, including where the
   * member's views stay in use by its other looks until then.
   */
  async function next(session, deadline, except) {
    const entries = new Map();
    let changed = () => {};
    const prefix = `$KV.${BUCKETS.unread}.`;
    const view = await client.follow(`KV_${BUCKETS.unread}`, `${prefix}${SUBJECTS.unreadOf(member)}`, (entry) => {
      const key = entry.subject.slice(prefix.length);
      if (isLive(entry)) entries.set(key, entry.seq);
      else entries.delete(key);
      changed();
    }, deadline);
    if (view === undefined) return undefined;
    try {
      await view.caughtUp();
      for (;;) {
        const wake = new Promise((resolve) => { changed = resolve; });
        const passing = new Set([...(await handedToRun(session)), ...except]);
        const { found, settled } = await firstNotIn(passing, entries);
        await settleUntil(settled, entries, found === undefined ? deadline : Date.now() + SETTLE_SHARE_MS);
        if (found !== undefined) return found;
        const left = deadline - Date.now();
        if (left <= 0) return undefined;
        await Promise.race([wake, new Promise((resolve) => setTimeout(resolve, left).unref?.())]);
      }
    } finally {
      await view.stop();
    }
  }

  /**
   * The oldest entry whose message is not in `passing` and whose read the board does not hold, as
   * `found` where there is one; and the entries passed over on the way that need removing, as
   * `settled`: those whose read the board holds, and those whose key names no message. Finding
   * comes first, so a message ready to hand over waits behind removals no longer than a look's
   * share of them.
   */
  async function firstNotIn(passing, entries) {
    const settled = [];
    for (const key of [...entries.keys()].sort((a, b) => entries.get(a) - entries.get(b))) {
      const address = addressOrUndefined(key);
      if (address === undefined) {
        settled.push(key);
        continue;
      }
      if (passing.has(address.id.toString())) continue;
      if ((await client.get(STREAM, SUBJECTS.fact('read', address))) !== null) {
        settled.push(key);
        continue;
      }
      const stored = await client.get(STREAM, SUBJECTS.post(address));
      if (stored === null) continue;
      const { id, from, thread, text } = parseRecord(stored.string());
      return { found: { id, from, thread, text }, settled };
    }
    return { settled };
  }

  /**
   * How many unread messages `next` would give `session`'s run now, one after another: the entries
   * not handed to the run whose read the board does not hold, from one listing and one request each.
   */
  async function count(session) {
    const known = await handedToRun(session);
    let waiting = 0;
    for (const address of await liveAddresses()) {
      if (known.has(address.id.toString())) continue;
      if ((await client.get(STREAM, SUBJECTS.fact('read', address))) === null) waiting += 1;
    }
    return waiting;
  }

  /**
   * Which of `ids` the board holds read, for the member's wake record to drop: those with no unread
   * entry left, since an entry is removed only once its read is held, and those whose read is held.
   */
  async function readAmong(ids) {
    if (ids.length === 0) return new Set();
    const live = new Map((await liveAddresses()).map((address) => [address.id.toString(), address]));
    const read = new Set();
    for (const id of ids) {
      const address = live.get(id);
      if (address === undefined || (await client.get(STREAM, SUBJECTS.fact('read', address))) !== null) read.add(id);
    }
    return read;
  }

  /** The addresses of the member's unread entries, from one listing. */
  async function liveAddresses() {
    const prefix = `$KV.${BUCKETS.unread}.`;
    const listed = await client.list(`KV_${BUCKETS.unread}`, `${prefix}${SUBJECTS.unreadOf(member)}`, { lastPerSubject: true });
    return listed.filter(isLive).map(({ subject }) => addressOrUndefined(subject.slice(prefix.length))).filter((address) => address !== undefined);
  }

  /** Removes the entries passed over, oldest first, while `deadline` has not passed; a later look removes the rest. */
  async function settleUntil(settled, entries, deadline) {
    for (const key of settled) {
      if (Date.now() >= deadline) return;
      await client.removeKey(BUCKETS.unread, key);
      entries.delete(key);
    }
  }

  function addressOrUndefined(key) {
    try {
      return SUBJECTS.parseAddress(key);
    } catch (error) {
      if (error instanceof BoardRefusal) return undefined;
      throw error;
    }
  }

  return { next, count, readAmong };
}
