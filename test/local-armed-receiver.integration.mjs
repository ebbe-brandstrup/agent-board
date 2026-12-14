import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { withoutBoardEntry } from './support/values/local/without-board-entry.mjs';

const critic = MemberId.parse('run/critic');

async function withBoard(run) {
  const root = path.join(await mkdtemp(path.join(tmpdir(), 'board-armed-')), 'board');
  try {
    await run(openLocalBoard(root, systemTiming, withoutBoardEntry(path.dirname(root))), root);
  } finally {
    await rm(path.dirname(root), { recursive: true, force: true });
  }
}

test("a member's receiver record that is not one the board wrote is refused as bad-record", () => withBoard(async (port, root) => {
  const file = boardFolder(root).receiver(critic);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{"receiver":"not an id"}');
  await assert.rejects(port.armedReceiver(critic), (error) => error instanceof BoardRefusal && error.code === 'bad-record');
}));
