import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, utimes } from 'node:fs/promises';
import path from 'node:path';
import { MemberId } from '../src/member-id.mjs';
import { boardName, keptReadsFolders } from '../src/receiver/kept-reads.mjs';
import { begunTurnsIn, keptReadsIn } from '../src/receiver/kept-reads-folder.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const scratch = scratchFolders('board-kept-reads-');
const [critic, builder] = [MemberId.parse('run/critic'), MemberId.parse('run/builder')];
const KEPT_FOR = 60_000;
const [FIRST, SECOND] = ['01JF0000000000000000000010', '01JF0000000000000000000011'];

test("a member's kept reads are kept as files, let go one by one, and a stale read of any member of the board is let go", async () => {
  const stateFolder = await scratch();
  const config = { adapter: 'local', folder: '/srv/board', stateFolder, keptReadsFor: KEPT_FOR };
  const place = (member) => ({ stateFolder, board: boardName(config), member });
  const [critics, builders] = [keptReadsIn(config, critic), keptReadsIn(config, builder)];
  await critics.keep([FIRST, SECOND]);
  await critics.keep([FIRST]);
  await builders.keep([FIRST]);
  assert.deepEqual([await critics.held(), await builders.held()], [[FIRST, SECOND], [FIRST]]);
  await critics.letGo([FIRST]);
  assert.deepEqual(await critics.held(), [SECOND]);
  const keptInTheFirstSecond = 1;
  await utimes(path.join(keptReadsFolders(place(builder)).member, FIRST), keptInTheFirstSecond, keptInTheFirstSecond);
  await critics.letGoStale(keptInTheFirstSecond * 1000 + KEPT_FOR);
  assert.deepEqual([await critics.held(), await builders.held()], [[SECOND], []]);
  assert.deepEqual(await readdir(keptReadsFolders(place(critic)).member), [SECOND]);
});

test('the turns a member began are kept beside its reads, by the names its harness gives them', async () => {
  const config = { adapter: 'local', folder: '/srv/board', stateFolder: await scratch(), keptReadsFor: KEPT_FOR };
  const [turns, reads] = [begunTurnsIn(config, critic), keptReadsIn(config, critic)];
  await turns.keep(['a-conversation/4', '..']);
  assert.deepEqual([(await turns.held()).sort(), await reads.held()], [['..', 'a-conversation/4'], []]);
  await turns.letGo(['a-conversation/4']);
  assert.deepEqual(await turns.held(), ['..']);
});
