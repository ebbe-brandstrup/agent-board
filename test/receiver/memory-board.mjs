import { setImmediate } from 'node:timers/promises';
import { asPort } from '../../src/adapter.mjs';
import { BoardId } from '../../src/ids.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { framed } from '../../src/receiver/frame.mjs';
import { receive } from '../../src/receiver/receiver.mjs';
import { SessionId } from '../../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, handedTo, lastWakeOf, withRunStarted, withWake } from '../../src/wake-record.mjs';
import { systemClock } from '../../src/system-clock.mjs';

export const critic = MemberId.parse('run/critic');
export const builder = MemberId.parse('run/builder');
export const [session, laterSession] = [SessionId.parse('the-session'), SessionId.parse('a-later-session')];

/** The interval the cases' receivers keep between wakes unless a case gives its own. */
export const INTERVAL = 1000;

/** The presence lease the cases' receivers keep their heartbeat on, unless a case gives its own. */
export const PRESENCE_MS = 30_000;

export const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: builder, thread: id, text, verifiedBy: 'credential' };
};

export const frameFor = (message, maxBytes) => framed(message, { reader: critic, maxBytes });

/**
 * A board in memory holding messages to the critic, none of them read, and the critic's wake record
 * (`wake-record.mjs`), committed whole as every board commits it, on a clock that a wait with
 * nothing unread, and a receiver's sleep, move on by their length. Such a wait also lets the event
 * loop turn, so a receiver that never ends is failed by the test runner's timeout rather than
 * holding the loop.
 *
 * `messages` is the board's own list, so a case may add to it as a sender would; a message with an
 * `arrivesAt` is on the board from that time on, and one without from the start. `duringWait` runs
 * inside each look, as another process would act while the receiver looks. A message in
 * `committedFirstElsewhere` is handed to the receiver's session by another receiver of it, which
 * commits its wake, the member's last, just before this one's first commit; an empty list is such a
 * wake handing nothing over. A message in `readWhileCommitting` has its
 * read recorded by its session as this receiver commits, as a prompt that carried it would.
 * `commitFails` is thrown by every commit, which then records nothing. `failsOnceCommitted` is
 * thrown by every question the receiver asks once a commit has succeeded. `wokenAt` is when the
 * member's session was last woken, as an earlier receiver recorded it. `withdrawalFails` is thrown
 * by a heartbeat of no lease, the withdrawal of presence.
 */
export function boardHolding(messages, { duringWait = () => {}, committedFirstElsewhere, readWhileCommitting = [], commitFails, failsOnceCommitted, wokenAt, withdrawalFails } = {}) {
  const calls = [];
  const read = new Set();
  const wakes = [];
  let record = wokenAt === undefined ? EMPTY_WAKE_RECORD : withWake(EMPTY_WAKE_RECORD, { session: SessionId.parse('earlier'), ids: [], at: wokenAt }, read);
  let armed;
  let time = 0;
  let elsewhereCommitted = false;
  const failIfCommitted = () => {
    if (failsOnceCommitted !== undefined && wakes.length > 0) throw failsOnceCommitted;
  };
  const isHanded = (to, id) => handedTo(record, to).has(id.toString());
  const arrived = () => messages.filter(({ arrivesAt = 0 }) => arrivesAt <= time);
  const waiting = (to) => arrived().filter(({ id }) => !isHanded(to, id) && !read.has(id.toString()));
  const port = asPort({
    post: unused,
    take: unused,
    markRead: unused,
    facts: async (reader, id) => {
      calls.push(['facts', id.toString(), reader.toString()]);
      failIfCommitted();
      return read.has(id.toString()) ? { delivered: 'then', read: 'later' } : { delivered: 'then' };
    },
    present: unused,
    recordBaseline: unused,
    recordLayer: unused,
    memberRecord: unused,
    memberState: unused,
    posts: unused,
    show: unused,
    records: unused,
    mayPost: unused,
    heartbeat: async (member, ttl) => {
      calls.push(['heartbeat', member.toString(), ttl, time]);
      if (ttl === 0 && withdrawalFails !== undefined) throw withdrawalFails;
      return { until: new Date(time + ttl).toISOString() };
    },
    armReceiver: async (member, receiver) => {
      calls.push(['arm', member.toString()]);
      armed = receiver;
    },
    armedReceiver: async () => armed,
    nextUnread: async (member, { session: to, timeout, except = [] }) => {
      calls.push(['nextUnread', member.toString()]);
      await duringWait({ arm: (receiver) => { armed = receiver; }, calls });
      const next = waiting(to).find(({ id }) => !except.map(String).includes(id.toString()));
      if (next === undefined) {
        time += timeout;
        await setImmediate();
      }
      return next;
    },
    unreadCount: async (member, to) => {
      calls.push(['unreadCount', member.toString()]);
      failIfCommitted();
      return waiting(to).length;
    },
    startRun: async (member, to) => {
      calls.push(['startRun', to.toString()]);
      record = withRunStarted(record, to, read);
    },
    commitWake: async (member, { session: to, ids, at, follows }) => {
      calls.push(['commitWake', to.toString(), ids.map(String), at]);
      if (commitFails !== undefined) throw commitFails;
      if (!elsewhereCommitted && committedFirstElsewhere !== undefined) {
        elsewhereCommitted = true;
        record = withWake(record, { session: to, ids: committedFirstElsewhere.map(String), at, follows: lastWakeOf(record) }, read);
        wakes.push(at);
      }
      for (const id of readWhileCommitting) read.add(id.toString());
      const next = withWake(record, { session: to, ids: ids.map(String), at, follows }, new Set());
      if (next === undefined) return false;
      record = next;
      wakes.push(at);
      return true;
    },
    lastWake: async (member) => {
      calls.push(['lastWake', member.toString()]);
      return lastWakeOf(record);
    },
  });
  const sleep = async (ms) => {
    calls.push(['sleep', ms]);
    time += ms;
    await setImmediate();
  };
  return {
    port,
    calls,
    wakes,
    now: () => time,
    sleep,
    markRead: (id) => read.add(id.toString()),
    handedTo: (to) => messages.filter(({ id }) => isHanded(to, id)).map(({ id }) => id.toString()),
  };
}

function unused() {
  throw new Error('the receiver does not use this operation');
}

const stillRunning = { sessionEnded: () => false, stopped: () => false };

/** Runs one receiver of the critic's `session` on the board, with `INTERVAL` between wakes unless `input` says otherwise. */
export const receiveWith = (board, input) => receive({
  port: board.port,
  member: critic,
  session,
  interval: INTERVAL,
  presence: PRESENCE_MS,
  receiver: BoardId.fresh(systemClock),
  ...input,
  effects: { ...stillRunning, now: board.now, sleep: board.sleep, ...input.effects },
});
