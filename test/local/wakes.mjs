import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MEMBERS } from '../contract/members.mjs';
import { CASE_MS, sessionsForEachTest } from '../contract/sessions.mjs';
import { eventually, newLocalBoard } from './board-factory.mjs';
import { boardFiles } from './board-files.mjs';
import { BoardId } from '../../src/ids.mjs';
import { boardFolder } from '../../src/local/board-folder.mjs';
import { MAX_OUTBOX_ENTRIES } from '../../src/local/outbox.mjs';
import { readRequest, serialiseRequest } from '../../src/forwarder/requests.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { HEARTBEATS_PER_LEASE } from '../../src/receiver/receiver.mjs';
import { DEFAULT_LEASES } from '../../src/timing.mjs';
import { systemClock } from '../../src/system-clock.mjs';

const { builder, critic } = MEMBERS;
const WAKE_CASE_MS = 3 * CASE_MS;

/** Texts whose frames a harness's rewrite changes: line ends to rewrite and tags to drop. */
const textNumbered = (n) => `message ${n}\nits <status>green</status> second line\nand a third`;

/**
 * What a case does to the board or to its harness before a stand-in Claude Code session starts
 * with unread messages waiting: `board(context)` acts on the board, and `rewrite` names how the
 * stand-in rewrites each receiver's standard error.
 */
export const CONDITIONS = Object.freeze({
  'no forwarder running': { board: async ({ board }) => board.stop() },
  'the outbox too full to queue a read': {
    board: async ({ board, signal }) => {
      await board.stop();
      const files = boardFiles(board.folder, signal);
      for (let entry = 0; entry < MAX_OUTBOX_ENTRIES; entry += 1) {
        await files.writeToOutbox(MemberId.parse(critic), { message: BoardId.fresh(systemClock), fact: 'read', attempt: BoardId.fresh(systemClock) }, serialiseRequest(readRequest()));
      }
    },
  },
  'a harness that writes line ends as \\r\\n': { rewrite: 'crlf' },
  'a harness that drops tags from the text': { rewrite: 'tags' },
  'a harness that rewrites every frame past reading': { rewrite: 'closing' },
});

/**
 * Registers, for each named condition and for one, two and three unread messages, a case that
 * starts a stand-in Claude Code session and asserts each message reaches it in one wake: the
 * messages waiting when it starts wake it once, together, nothing else does, and neither the
 * session's later receivers, a prompt typed by hand nor a compaction of its conversation wake it
 * again.
 *
 * @param {string[]} names keys of `CONDITIONS`
 */
export function wakeOncePerMessage(names) {
  describe('a session is handed each message in one wake, whatever happens to its read', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newLocalBoard);
    const { postNumbered, aReceiverWaitsAWholeInterval, wakesBy } = wakeWatch(board, signal);
    for (const name of names) {
      const condition = CONDITIONS[name];
      for (const count of [1, 2, 3]) {
        test(`${count} unread, with ${name}`, { timeout: WAKE_CASE_MS }, async () => {
          const posted = await postNumbered(count);
          await condition.board?.({ board: board(), signal: signal() });
          const session = sessions().claude(critic, { rewrite: condition.rewrite });
          await session.event('prompt');
          await typedAndCompacted(session);
          await aReceiverWaitsAWholeInterval();
          const events = await session.events();
          assert.deepEqual(posted.map(({ id }) => wakesBy(events, id).length), posted.map(() => 1));
          assert.equal(events.filter(({ event }) => event === 'prompt').length, 1);
        });
      }
    }
  });
}

/**
 * Registers a case where a stand-in Claude Code session is woken for two unread messages under the
 * named condition, ends, and is taken up again under its id in a new process, and asserts that each
 * run is handed each message in one wake, however its later prompts and compactions go.
 *
 * @param {string} name a key of `CONDITIONS` under which reads are not recorded
 */
export function wakeOncePerRun(name) {
  describe('a session taken up again under its id in a new process is a new run of it, handed once more each message it never read', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newLocalBoard);
    const { postNumbered, aReceiverWaitsAWholeInterval, wakesBy } = wakeWatch(board, signal);
    test(`2 unread, with ${name}`, { timeout: WAKE_CASE_MS }, async () => {
      const posted = await postNumbered(2);
      await CONDITIONS[name].board({ board: board(), signal: signal() });
      const first = sessions().claude(critic, { id: 'taken-up-again' });
      await first.event('prompt');
      await first.end();
      const second = sessions().claude(critic, { id: 'taken-up-again', source: 'resume' });
      await second.event('prompt');
      await typedAndCompacted(second);
      await aReceiverWaitsAWholeInterval();
      for (const run of [first, second]) {
        const events = await run.events();
        assert.deepEqual(posted.map(({ id }) => wakesBy(events, id).length), [1, 1]);
        assert.equal(events.filter(({ event }) => event === 'prompt').length, 1);
      }
    });
  });
}

/** What a wake case watches the board and a session's events with, on the test's board and signal. */
function wakeWatch(board, signal) {
  const heartbeatUntil = async () => {
    const text = await readFile(boardFolder(board().folder).heartbeat(MemberId.parse(critic)), 'utf8').catch(() => undefined);
    return text === undefined ? 0 : Date.parse(JSON.parse(text).until);
  };
  return {
    postNumbered: async (count) => {
      const posted = [];
      for (let n = 1; n <= count; n += 1) posted.push((await board().run(['post', '--from', builder, '--to', critic, textNumbered(n)])).value);
      return posted;
    },
    /**
     * Waits until the member's receiver has waited a whole heartbeat interval from now: a waiting
     * receiver renews the member's heartbeat every presence lease over `HEARTBEATS_PER_LEASE`, and a receiver that
     * handed a message back would wake the session many times within it.
     */
    aReceiverWaitsAWholeInterval: () => {
      const from = Date.now();
      return eventually(signal(), heartbeatUntil, (until) => until - from >= DEFAULT_LEASES.presence * (1 + 1 / HEARTBEATS_PER_LEASE) - 1000);
    },
    wakesBy: (events, id) => events.filter(({ event, prompt }) => event === 'prompt' && prompt.includes(`Message ${id} `)),
  };
}

/** Gives a session a prompt typed by hand, then compacts its conversation, as a live session may. */
async function typedAndCompacted(session) {
  session.type();
  await session.event('typed');
  session.compact();
  await session.event('compacted');
}
