import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BoardId } from '../src/ids.mjs';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { withoutBoardEntry } from './support/values/local/without-board-entry.mjs';

const critic = MemberId.parse('run/critic');
const builder = MemberId.parse('run/builder');

async function withBoard(run) {
  const root = path.join(await mkdtemp(path.join(tmpdir(), 'board-armed-')), 'board');
  try {
    await run(openLocalBoard(root, systemTiming, withoutBoardEntry(path.dirname(root))), root);
  } finally {
    await rm(path.dirname(root), { recursive: true, force: true });
  }
}

test('a member with no receiver armed has none', () => withBoard(async (port) => {
  assert.equal(await port.armedReceiver(critic), undefined);
}));

test('the receiver armed last is the armed one, for its member alone', () => withBoard(async (port) => {
  const [first, second] = [BoardId.fresh(systemClock), BoardId.fresh(systemClock)];
  await port.armReceiver(critic, first);
  assert.ok((await port.armedReceiver(critic)).equals(first));
  await port.armReceiver(critic, second);
  assert.ok((await port.armedReceiver(critic)).equals(second));
  assert.equal(await port.armedReceiver(builder), undefined);
}));

test('of receivers armed at once, exactly one is the armed one, and it stays so', () => withBoard(async (port) => {
  const receivers = Array.from({ length: 16 }, () => BoardId.fresh(systemClock));
  await Promise.all(receivers.map((receiver) => port.armReceiver(critic, receiver)));
  const armed = await port.armedReceiver(critic);
  assert.equal(receivers.filter((receiver) => receiver.equals(armed)).length, 1);
  assert.ok((await port.armedReceiver(critic)).equals(armed));
}));

test("a member's receiver record that is not one the board wrote is refused as bad-record", () => withBoard(async (port, root) => {
  const file = boardFolder(root).receiver(critic);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{"receiver":"not an id"}');
  await assert.rejects(port.armedReceiver(critic), (error) => error instanceof BoardRefusal && error.code === 'bad-record');
}));
