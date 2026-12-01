import { parseRecord } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { isLive, isWrongLastSequence } from './board-client.mjs';
import { BUCKETS, STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * A member's unread messages and hand-over records on the NATS board, as one connection keeps them.
 *
 * The `unread` bucket holds one entry per post, which the server copies from the board, so the
 * member's entries are its unread messages until a receiver removes one whose read the board holds.
 * Each look follows the member's entries for as long as it waits and no longer, so a change wakes
 * it without asking the server again, and the follow's view is free again once the look ends; it
 * looks once the server has nothing more of the member's entries pending for the follow. A
 * session's hand-overs are read with one listing the first time the connection looks for that
 * session, and then remembered with those it makes until the session's run starts again or the
 * message is read, so a look passes over what this run was handed without asking the server. A
 * hand-over another connection makes meanwhile is found when this one records it, which the bucket
 * refuses.
 *
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member
 */
export function unreadOf(client, member) {
  const handed = new Map();
  /** What `session`'s run was handed, read from its hand-over records with one listing the first time this connection looks for it. */
  async function handedToRun(session) {
    if (!handed.has(session.toString())) {
      const ids = (await handOverRecords(SUBJECTS.handOversOfSession(member, session))).map((record) => record.split('.').at(-1));
      handed.set(session.toString(), new Set(ids));
    }
    return handed.get(session.toString());
  }

  /**
   * The oldest unread message to the member not handed to `session`'s current run, waiting until
   * `deadline` for one; undefined at the deadline, including where the member's views stay in use
   * by its other looks until then.
   */
  async function next(session, deadline) {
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
        const { found, settled } = await firstNotHandedTo(session, entries);
        if (found !== undefined) return found;
        await settleUntil(settled, entries, deadline);
        const left = deadline - Date.now();
        if (left <= 0) return undefined;
        await Promise.race([wake, new Promise((resolve) => setTimeout(resolve, left).unref?.())]);
      }
    } finally {
      await view.stop();
    }
  }

  /**
   * The oldest entry not handed to `session`'s run whose read the board does not hold, as `found`;
   * and, where there is none, the entries passed over that need removing, as `settled`: those whose
   * read the board holds, and those whose key names no message. Finding comes first, so a message
   * ready to hand over never waits behind removals.
   */
  async function firstNotHandedTo(session, entries) {
    const known = await handedToRun(session);
    const settled = [];
    for (const key of [...entries.keys()].sort((a, b) => entries.get(a) - entries.get(b))) {
      const address = addressOrUndefined(key);
      if (address === undefined) {
        settled.push({ key });
        continue;
      }
      if (known.has(address.id.toString())) continue;
      if ((await client.get(STREAM, SUBJECTS.fact('read', address))) !== null) {
        settled.push({ key, address });
        continue;
      }
      const stored = await client.get(STREAM, SUBJECTS.post(address));
      if (stored === null) continue;
      const { id, from, thread, text } = parseRecord(stored.string());
      return { found: { id, from, thread, text } };
    }
    return { settled };
  }

  /** Removes the entries passed over, oldest first, while `deadline` has not passed; a later look removes the rest. */
  async function settleUntil(settled, entries, deadline) {
    for (const { key, address } of settled) {
      if (Date.now() >= deadline) return;
      if (address === undefined) {
        await client.removeKey(BUCKETS.unread, key);
        entries.delete(key);
      } else {
        await settle(key, address, entries);
      }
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

  /** Removes a read message's unread entry and every hand-over record of it. */
  async function settle(key, { id }, entries) {
    await client.removeKey(BUCKETS.unread, key);
    entries.delete(key);
    for (const record of await handOverRecords(SUBJECTS.handOversOfMessage(member, id))) await client.removeKey(BUCKETS.handovers, record);
    for (const known of handed.values()) known.delete(id.toString());
  }

  async function handOverRecords(filter) {
    const prefix = `$KV.${BUCKETS.handovers}.`;
    return (await client.list(`KV_${BUCKETS.handovers}`, `${prefix}${filter}`, { lastPerSubject: true })).filter(isLive).map(({ subject }) => subject.slice(prefix.length));
  }

  return {
    next,
    startRun: async (session) => {
      handed.delete(session.toString());
      for (const record of await handOverRecords(SUBJECTS.handOversOfSession(member, session))) await client.removeKey(BUCKETS.handovers, record);
    },
    recordHandOver: async (session, id) => {
      try {
        await (await client.bucket(BUCKETS.handovers)).create(SUBJECTS.handOver(member, session, id), '');
      } catch (error) {
        if (!isWrongLastSequence(error)) throw error;
        (await handedToRun(session)).add(id.toString());
        return false;
      }
      (await handedToRun(session)).add(id.toString());
      return true;
    },
  };
}
