import { handedItem, standInWhereUnreadable } from '../unreadable.mjs';
import { KINDS_ENDING_UNREAD } from '../outcomes.mjs';
import { handedTo } from '../wake-record.mjs';
import { isLive } from './stream-views.mjs';
import { BUCKETS } from './layout.mjs';
import { isHeldAt, postAt } from './messages.mjs';
import { SUBJECTS } from './subjects.mjs';
import { addressOrUndefined, ASKS, LOOK_WALK, lookWalk } from './unread-walk.mjs';
import { answeredWalk } from '../walk.mjs';

/**
 * A member's unread messages on the NATS board, as one connection looks for them.
 *
 * The `unread` bucket holds one entry per post, which the server copies from the board, so the
 * member's entries are its unread messages and those no longer unread whose entry nobody has removed yet,
 * as one whose forwarder ended between returning it and removing its entry. A message is no longer unread
 * once the board holds a fact that ends that (`KINDS_ENDING_UNREAD`), which every answer here asks for, so
 * an entry left behind is given to nobody. An entry is asked for without its message's text, however many
 * there are.
 *
 * Each look follows the member's entries for as long as it waits and no longer, so a change wakes
 * it without asking the server again, and the follow's view is free again once the look ends; it
 * looks once the server has nothing more of the member's entries pending for the follow. What a
 * session's run was handed is read from the member's wake record (`wake-records.mjs`) at each look.
 *
 * @param {object} client a member's client, on whose `clock` a look's deadline is read and its waits
 *   are slept, so they end with its connection
 * @param {import('../member-id.mjs').MemberId} member
 * @param {{ read: () => Promise<{ record: object }> }} wakes the member's wake record
 */
export function unreadOf(client, member, wakes) {
  const { clock } = client;
  /** Whether the message at `address` is no longer unread, each fact that would say so asked for at once. */
  const isNoLongerUnread = async (address) => (await Promise.all(KINDS_ENDING_UNREAD.map((kind) => isHeldAt(client, SUBJECTS.fact(kind, address))))).includes(true);
  const handedToRun = async ({ session, holder }) => handedTo((await wakes.read()).record, session, holder);

  /**
   * The oldest unread message to the member not handed to `run`, a session's current run as the
   * harness process `holder` holds it, `{ session, holder }`, nor named in `except`, waiting until `deadline` for one; undefined at the deadline, including where the
   * member's views stay in use by its other looks until then. How long it runs past `deadline` does
   * not grow with the backlog of entries whose messages are no longer unread: past it, a walk begins no
   * entry's work but its first. It removes every such entry it passes, so the next look starts past
   * them.
   */
  async function next(run, deadline, except) {
    const entries = new Map();
    let changed = () => {};
    const prefix = `$KV.${BUCKETS.unread}.`;
    const view = await client.follow(`KV_${BUCKETS.unread}`, `${prefix}${SUBJECTS.unreadOf(member)}`, (entry) => {
      const key = entry.subject.slice(prefix.length);
      if (isLive(entry)) entries.set(key, entry.seq);
      else entries.delete(key);
      changed();
    }, deadline, { headersOnly: true });
    if (view === undefined) return undefined;
    try {
      await view.caughtUp();
      for (;;) {
        const wake = new Promise((resolve) => { changed = resolve; });
        const passing = new Set([...(await handedToRun(run)), ...except]);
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

  /** The message a walk of the entries (`lookWalk`) finds by `deadline`, each of its asks answered from the server. */
  function firstNotIn(passing, entries, deadline) {
    return answeredWalk(lookWalk(entries, passing), {
      [ASKS.timeLeft]: () => clock.now() < deadline,
      [ASKS.noLongerUnread]: ({ address }) => isNoLongerUnread(address),
      [ASKS.settle]: async ({ key }) => {
        await client.removeKey(BUCKETS.unread, key);
        entries.delete(key);
      },
      [ASKS.post]: async ({ address }) => {
        const post = await postAt(client, address).catch(standInWhereUnreadable(address.id));
        return post === undefined ? undefined : handedItem(post);
      },
    }, LOOK_WALK);
  }

  /**
   * How many unread messages `next` would give `run` now, one after another: the entries not handed
   * to the run whose messages are still unread, from one listing and two requests each, made together.
   */
  async function count(run) {
    const known = await handedToRun(run);
    let waiting = 0;
    for (const address of await liveAddresses()) {
      if (known.has(address.id.toString())) continue;
      if (!(await isNoLongerUnread(address))) waiting += 1;
    }
    return waiting;
  }

  /**
   * Which of `ids` are no longer unread, for the member's wake record to drop: those with no unread
   * entry left, since an entry is removed only once a read or a return of its message is held, and those
   * whose read or return is held.
   */
  async function noLongerUnreadAmong(ids) {
    if (ids.length === 0) return new Set();
    const live = new Map((await liveAddresses()).map((address) => [address.id.toString(), address]));
    const noLongerUnread = new Set();
    for (const id of ids) {
      const address = live.get(id);
      if (address === undefined || await isNoLongerUnread(address)) noLongerUnread.add(id);
    }
    return noLongerUnread;
  }

  /** The addresses of the member's unread entries, from one listing. */
  async function liveAddresses() {
    const prefix = `$KV.${BUCKETS.unread}.`;
    const listed = await client.list(`KV_${BUCKETS.unread}`, `${prefix}${SUBJECTS.unreadOf(member)}`, { lastPerSubject: true, headersOnly: true });
    return listed.filter(isLive).map(({ subject }) => addressOrUndefined(subject.slice(prefix.length))).filter((address) => address !== undefined);
  }

  return { next, count, noLongerUnreadAmong };
}
