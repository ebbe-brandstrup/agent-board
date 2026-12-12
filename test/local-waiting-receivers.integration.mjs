import { NO_CASE, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { startSupervised } from './support/places/run-board.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { commandPath } from './support/places/commands.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';

const HANDED_UNREAD = 30000;
const WAITING_RECEIVERS = 3;
const PROBES = 10;
const SESSION = 'scan';
/** The instant the cases' records are stamped with, taken from no clock, in milliseconds and as text. */
const AT_MS = 1_700_000_000_000;
const AT = '2023-11-14T22:13:20.000Z';

/** A process that waits on the member's unread messages for its session over and over, as a waiting receiver does. */
const WAITER = `
import { openLocalBoard } from ${JSON.stringify(new URL('../src/local/adapter.mjs', import.meta.url).href)};
import { MemberId } from ${JSON.stringify(new URL('../src/member-id.mjs', import.meta.url).href)};
import { SessionId } from ${JSON.stringify(new URL('../src/session-id.mjs', import.meta.url).href)};
import { systemClock } from ${JSON.stringify(new URL('../src/system-clock.mjs', import.meta.url).href)};
import { timingOf } from ${JSON.stringify(new URL('../src/timing.mjs', import.meta.url).href)};
const port = openLocalBoard(process.argv[1], timingOf(undefined, systemClock), { running: process.argv[4], env: process.env });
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
  await board.port().commitWake(critic, { session: SessionId.parse(SESSION), ids: ids.map(String), at: AT_MS });

  const starting = Array.from({ length: WAITING_RECEIVERS }, () => startSupervised(process.execPath, ['--input-type=module', '-e', WAITER, board.folder, MEMBERS.critic, SESSION, commandPath('board')], { env: board.envOf(), stdio: ['ignore', 'pipe', 'inherit'] }));
  waitersFirst = async () => {
    const waiters = (await Promise.allSettled(starting)).filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
    for (const waiter of waiters) waiter.kill('SIGKILL');
    await Promise.all(waiters.map((waiter) => settles(NO_CASE, waiter.exited, `the waiting receiver ${waiter.pid} exits on SIGKILL`)));
  };
  await Promise.all(starting.map(async (started) => {
    const { supervisor } = await started;
    supervisor.stdout.resume();
    await settles(t.signal, once(supervisor.stdout, 'data'), 'a waiting receiver has waited once');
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
  const at = AT;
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
