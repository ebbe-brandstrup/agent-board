import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemTiming } from './clock.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';

const HANDED_UNREAD = 30000;
const WAITING_RECEIVERS = 3;
const PROBES = 10;
const SESSION = 'scan';
/** The instant the cases' records are stamped with, taken from no clock. */
const AT_MS = 1_700_000_000_000;

/** A process that waits on the member's unread messages for its session over and over, as a waiting receiver does. */
const WAITER = `
import { openLocalBoard } from ${JSON.stringify(new URL('../src/local/adapter.mjs', import.meta.url).href)};
import { MemberId } from ${JSON.stringify(new URL('../src/member-id.mjs', import.meta.url).href)};
import { SessionId } from ${JSON.stringify(new URL('../src/session-id.mjs', import.meta.url).href)};
import { systemClock } from ${JSON.stringify(new URL('../src/system-clock.mjs', import.meta.url).href)};
import { timingOf } from ${JSON.stringify(new URL('../src/timing.mjs', import.meta.url).href)};
const port = openLocalBoard(process.argv[1], timingOf(undefined, systemClock));
const [member, session] = [MemberId.parse(process.argv[2]), SessionId.parse(process.argv[3])];
for (;;) {
  await port.nextUnread(member, { session, timeout: 500 });
  process.stdout.write('waited\\n');
}
`;

test('receivers waiting on a member with thousands of handed, unread messages do not hold the forwarder off other members’ posts', async (t) => {
  const board = await newLocalBoard();
  // The waiters read the record, which can hold the forwarder's pass, and so its stop, until they have gone.
  let waitersFirst = async () => {};
  t.after(async () => {
    await waitersFirst();
    await board.close();
  });
  await board.grant(GRANTS);
  await board.start();
  const folder = boardFolder(board.folder);
  const critic = MemberId.parse(MEMBERS.critic);
  const ids = await recordPostsTo(folder.record, critic, HANDED_UNREAD);
  await openLocalBoard(board.folder, systemTiming).commitWake(critic, { session: SessionId.parse(SESSION), ids: ids.map(String), at: AT_MS });

  const waiters = Array.from({ length: WAITING_RECEIVERS }, () => spawn(process.execPath, ['--input-type=module', '-e', WAITER, board.folder, MEMBERS.critic, SESSION], { stdio: ['ignore', 'pipe', 'inherit'] }));
  waitersFirst = () => Promise.all(waiters.map((waiter) => {
    const exited = once(waiter, 'exit');
    waiter.kill('SIGKILL');
    return waiter.exitCode === null && waiter.signalCode === null ? exited : undefined;
  }));
  await Promise.all(waiters.map(async (waiter) => {
    waiter.stdout.resume();
    await once(waiter.stdout, 'data');
  }));

  const probes = [];
  for (let n = 0; n < PROBES; n += 1) {
    const { status, value } = await board.run(['post', '--from', MEMBERS.orchestrator, '--to', MEMBERS.builder, `probe ${n}`]);
    probes.push({ status, refused: value.refused, delivered: typeof value.thread === 'string', queued: value.queued });
  }
  assert.deepEqual(probes.filter(({ status, delivered }) => status !== 0 || !delivered), [], JSON.stringify(probes));
});

/** Records posts from the builder to `member`, each with its delivered fact, in one decision, and returns their ids. */
async function recordPostsTo(file, member, count) {
  const from = MemberId.parse(MEMBERS.builder);
  const at = new Date(AT_MS).toISOString();
  const ids = Array.from({ length: count }, () => BoardId.fresh(systemClock));
  const record = openRecordForWriting(file, { clock: systemTiming.clock });
  try {
    await record.decideAll(ids.map((id) => () => ({
      outcome: 'recorded',
      records: [newPost({ id, from, to: member, text: 'handed, never read', verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: from, at })],
    })));
  } finally {
    record.close();
  }
  return ids;
}
