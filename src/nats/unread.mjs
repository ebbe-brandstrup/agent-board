import { handedMessage, parseRecord } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { handedTo } from '../wake-record.mjs';
import { isLive } from './board-client.mjs';
import { BUCKETS, STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * A member's unread messages on the NATS board, as one connection looks for them.
 *
 * The `unread` bucket holds one entry per post, which the server copies from the board, so the
 * member's entries are its unread messages until a receiver removes one whose read the board holds.
 * Each look follows the member's entries for as long as it waits and no longer, so a change wakes
 * it without asking the server again, and the follow's view is free again once the look ends; it
 * looks once the server has nothing more of the member's entries pending for the follow. What a
 * session's run was handed is read from the member's wake record (`wake-records.mjs`) at each look.
 *
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member
 * @param {{ read: () => Promise<{ record: object }> }} wakes the member's wake record
 * @param {import('../system-clock.mjs').Clock} clock what a look's deadline is read on, and what it waits on
 */
export function unreadOf(client, member, wakes, clock) {
  const handedToRun = async (session) => handedTo((await wakes.read()).record, session);

  /**
   * The oldest unread message to the member not handed to `session`'s current run nor named in
   * `except`, waiting until `deadline` for one; undefined at the deadline, including where the
   * member's views stay in use by its other looks until then. How long it runs past `deadline` does
   * not grow with the backlog of entries whose read the board holds: past it, a walk begins no
   * entry's work but its first. It removes every such entry it passes, so the next look starts past
   * them.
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
        const found = await firstNotIn(passing, entries, deadline);
        if (found !== undefined) return found;
        const left = deadline - clock.now();
        if (left <= 0) return undefined;
        await changedOrWaited(wake, left);
      }
    } finally {
      await view.stop();
    }
  }

  /** Resolves once `changed` has, or `left` milliseconds have passed; with no deadline, once it has. */
  async function changedOrWaited(changed, left) {
    if (left === Infinity) return changed;
    const waiting = new AbortController();
    try {
      await Promise.race([changed, clock.sleep(left, { signal: waiting.signal })]);
    } finally {
      waiting.abort();
    }
  }

  /**
   * The oldest entry's message that is not in `passing` and whose read the board does not hold,
   * where the walk reaches one by `deadline`; the entries it passes on the way whose read the board
   * holds, or whose key names no message, it removes as it passes them. Entries in `passing` cost
   * the server nothing and are passed whatever the time; each other entry is one request or two, and
   * none is begun past `deadline` but the walk's first, so every walk makes progress on the backlog.
   */
  async function firstNotIn(passing, entries, deadline) {
    let worked = false;
    for (const key of [...entries.keys()].sort((a, b) => entries.get(a) - entries.get(b))) {
      const address = addressOrUndefined(key);
      if (address !== undefined && passing.has(address.id.toString())) continue;
      if (worked && clock.now() >= deadline) return undefined;
      worked = true;
      const found = await unreadMessageOrRemove(key, address, entries);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /**
   * The message `key` names where its read is not held; undefined, having removed the entry, where
   * its read is held or the key names no message; undefined, leaving it, where the board holds no
   * such post.
   */
  async function unreadMessageOrRemove(key, address, entries) {
    if (address === undefined || (await client.get(STREAM, SUBJECTS.fact('read', address))) !== null) {
      await client.removeKey(BUCKETS.unread, key);
      entries.delete(key);
      return undefined;
    }
    const stored = await client.get(STREAM, SUBJECTS.post(address));
    return stored === null ? undefined : handedMessage(parseRecord(stored.string()));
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
