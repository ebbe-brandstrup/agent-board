import { setImmediate } from 'node:timers/promises';
import { asPort } from '../../src/adapter.mjs';
import { BoardId } from '../../src/ids.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { framed } from '../../src/receiver/frame.mjs';
import { receive } from '../../src/receiver/receiver.mjs';
import { SessionId } from '../../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, handedTo, lastWakeOf, withHandOverReleased, withRunStarted, withWake } from '../../src/wake-record.mjs';
import { applyBaseline } from '../../src/member-events.mjs';
import { armedReceiverOf } from '../../src/member-record.mjs';
import { systemClock } from '../../src/system-clock.mjs';
import { msOfTime } from '../../src/time-forms.mjs';

export const critic = MemberId.parse('run/critic');
export const builder = MemberId.parse('run/builder');
export const [session, laterSession] = [SessionId.parse('the-session'), SessionId.parse('a-later-session')];

/** The interval the cases' receivers keep between wakes unless a case gives its own. */
export const INTERVAL = 1000;

/** The presence lease the cases' receivers keep their waiter lease on, unless a case gives its own. */
export const PRESENCE_MS = 30_000;

/** The harness process the cases' receivers serve, unless a case gives its own. */
export const HARNESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1765000000.000001' });

/** When the board's clock starts: a real time, as the member's record takes no other. */
const BOARD_START_MS = msOfTime('2026-12-01T10:00:00.000Z');

export const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: builder, thread: id, text, verifiedBy: 'credential' };
};

export const frameFor = (message, maxBytes) => framed(message, { reader: critic, maxBytes });

/**
 * A board in memory holding messages to the critic, none of them read, the critic's wake record
 * (`wake-record.mjs`), committed whole as every board commits it, and the critic's record
 * (`member-record.mjs`), changed by `applyBaseline` as every board changes it, on a clock that a
 * wait with nothing unread, and a receiver's sleep, move on by their length. Such a wait also lets the event loop turn, so a receiver that never ends is failed by
 * the test runner's timeout rather than holding the loop. The clock reads a real time, as the
 * record's events need, and every time a case gives or reads here (`arrivesAt`, `wokenAt`, `wakes`,
 * and the times in `calls`) counts from the board's start, so a case reads as if from zero.
 *
 * `messages` is the board's own list, so a case may add to it as a sender would; a message with an
 * `arrivesAt` is on the board from that time on, and one without from the start. `duringWait` runs
 * inside each look, as another process would act while the receiver looks, given `arm`, which arms
 * another receiver of the session by recording its arming, `removeRecord`, which leaves the member
 * with no record, and `recordBaseline`, which writes another receiver's events. A message in
 * `committedFirstElsewhere` is handed to the receiver's session by another receiver of it, which
 * commits its wake, the member's last, just before this one's first commit; an empty list is such a
 * wake handing nothing over. A message in `readWhileCommitting` has its
 * read recorded by its session as this receiver commits, as a prompt that carried it would.
 * `commitFails` is thrown by every commit, which then records nothing. `failsOnceCommitted` is
 * thrown by every question the receiver asks once a commit has succeeded. `wokenAt` is when the
 * member's session was last woken, as an earlier receiver recorded it. `withdrawalFails` is thrown
 * by a `waiter-ended`, the withdrawal of the receiver's waiter, which then writes nothing.
 *
 * A `recordBaseline` is in `calls` as its kind, its time and, where it has one, its lease's length.
 */
export function boardHolding(messages, { duringWait = () => {}, committedFirstElsewhere, readWhileCommitting = [], commitFails, failsOnceCommitted, wokenAt, withdrawalFails } = {}) {
  const calls = [];
  const read = new Set();
  const wakes = [];
  let record = wokenAt === undefined ? EMPTY_WAKE_RECORD : withWake(EMPTY_WAKE_RECORD, { session: SessionId.parse('earlier'), ids: [], at: BOARD_START_MS + wokenAt }, read);
  let memberRecord;
  let time = BOARD_START_MS;
  let elsewhereCommitted = false;
  const failIfCommitted = () => {
    if (failsOnceCommitted !== undefined && wakes.length > 0) throw failsOnceCommitted;
  };
  const isHanded = (to, id) => handedTo(record, to).has(id.toString());
  const arrived = () => messages.filter(({ arrivesAt = 0 }) => BOARD_START_MS + arrivesAt <= time);
  const waiting = (to) => arrived().filter(({ id }) => !isHanded(to, id) && !read.has(id.toString()));
  /** Another receiver of the session armed, with the cases' harness, in place of the record's waiter. */
  const armedAnother = (receiver) => {
    memberRecord = applyBaseline(memberRecord, { kind: 'waiter-armed', session, waiter: receiver, replaces: armedReceiverOf(memberRecord), at: time, until: time + PRESENCE_MS, harness: HARNESS });
  };
  const recordRemoved = () => {
    memberRecord = undefined;
  };
  const recordBaseline = async (member, event) => {
    calls.push(['recordBaseline', event.kind, event.at - BOARD_START_MS, ...(event.until === undefined ? [] : [event.until - event.at])]);
    if (event.kind === 'waiter-ended' && withdrawalFails !== undefined) throw withdrawalFails;
    memberRecord = applyBaseline(memberRecord, event);
    return memberRecord;
  };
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
    recordBaseline,
    recordLayer: unused,
    memberRecord: async () => memberRecord,
    memberState: unused,
    posts: unused,
    show: unused,
    records: unused,
    mayPost: unused,
    heartbeat: unused,
    armedReceiver: async () => armedReceiverOf(memberRecord),
    nextUnread: async (member, { session: to, timeout, except = [] }) => {
      calls.push(['nextUnread', member.toString()]);
      await duringWait({ arm: armedAnother, removeRecord: recordRemoved, recordBaseline, calls });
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
      record = withRunStarted(record, { session: to }, read);
    },
    commitWake: async (member, { session: to, ids, at, follows }) => {
      calls.push(['commitWake', to.toString(), ids.map(String), at - BOARD_START_MS]);
      if (commitFails !== undefined) throw commitFails;
      if (!elsewhereCommitted && committedFirstElsewhere !== undefined) {
        elsewhereCommitted = true;
        record = withWake(record, { session: to, ids: committedFirstElsewhere, at, follows: lastWakeOf(record) }, read);
        wakes.push(at - BOARD_START_MS);
      }
      for (const id of readWhileCommitting) read.add(id.toString());
      const next = withWake(record, { session: to, ids, at, follows }, new Set());
      if (next === undefined) return false;
      record = next;
      wakes.push(at - BOARD_START_MS);
      return true;
    },
    releaseHandOver: async (member, { session: to, ids }) => {
      calls.push(['releaseHandOver', to.toString(), ids.map(String)]);
      record = withHandOverReleased(record, { session: to, ids }, read);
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
    record: () => memberRecord,
  };
}

function unused() {
  throw new Error('the receiver does not use this operation');
}

const stillRunning = { sessionEnded: () => false, stopped: () => false, harnessProcess: async () => HARNESS };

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
