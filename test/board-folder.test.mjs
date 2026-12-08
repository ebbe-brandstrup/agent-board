import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { boardFolder, modeOf } from '../src/local/board-folder.mjs';
import { temporaryNameFor } from '../src/local/files.mjs';
import { makeBoardFolder, writeInBoard } from '../src/local/board-folders.mjs';
import { ASKS, requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { longestMemberId, MemberId } from '../src/member-id.mjs';
import { scratchFolders } from './scratch.mjs';
import { systemTiming } from './clock.mjs';

const newDeep = scratchFolders('deep-');

test('the folder holding members, and each member id segment in it, is shared and sticky', () => {
  assert.equal(modeOf(['members']), 0o1777);
  assert.equal(modeOf(['members', 'run']), 0o1777);
  assert.equal(modeOf(['members', 'run', 'critic']), 0o1777);
});

test("a member's outbox and state are writable by their owner alone", () => {
  assert.equal(modeOf(['members', 'run', 'critic', '.outbox']), 0o755);
  assert.equal(modeOf(['members', 'run', 'critic', '.state']), 0o755);
});

test("the board folder and the forwarder's folders are writable by their owner alone", () => {
  for (const parts of [[], ['forwarders'], ['grants']]) {
    assert.equal(modeOf(parts), 0o755, parts.join('/'));
  }
});

/** The most bytes in a path macOS takes, its terminating zero included. */
const PATH_MAX = 1024;

/**
 * Makes a folder whose path is exactly `length` bytes long, under the system's temporary folder,
 * measured with no symbolic link in it, since the file system counts the path it resolves.
 */
async function folderOfLength(length) {
  let folder = await newDeep();
  while (folder.length < length) {
    const room = length - folder.length - 1;
    folder = path.join(folder, 'd'.repeat(Math.min(room, 200)));
  }
  await mkdir(folder, { recursive: true });
  return folder;
}

test("the longest member id's deepest file, a request's temporary file, is made under a board folder that takes more than half of a path", async () => {
  const request = requestFileName({ message: BoardId.fresh(), fact: ASKS.acknowledge, attempt: BoardId.fresh() });
  const underBoard = path.join('members', ...longestMemberId().toPath(), '.outbox', temporaryNameFor(request, Date.now()));
  const boardLength = PATH_MAX - 1 - underBoard.length - 1;
  assert.ok(boardLength > PATH_MAX / 2, `${boardLength} bytes are left for the board folder`);
  const root = await folderOfLength(boardLength);
  assert.equal(root.length, boardLength);
  const folder = boardFolder(root);
  const file = path.join(folder.outbox(longestMemberId()), request);
  await writeInBoard(root, file, '{}', systemTiming.clock.now);
  await access(file);
});

const newBoard = scratchFolders('board-folders-');
const exists = (file) => access(file).then(() => true, () => false);
const member = MemberId.parse('run/builder');

async function boardGranting(user) {
  const root = await newBoard();
  await writeInBoard(root, path.join(root, 'grants', 't.json'), JSON.stringify({ members: { 'run/builder': user === undefined ? {} : { user } } }), systemTiming.clock.now);
  return { root, folder: boardFolder(root) };
}

test("a member's outbox and state are made where the entry names the user running, or no user", async () => {
  for (const user of [userInfo().username, undefined]) {
    const { root, folder } = await boardGranting(user);
    await makeBoardFolder(root, folder.outbox(member));
    await makeBoardFolder(root, folder.state(member));
    assert.deepEqual([await exists(folder.outbox(member)), await exists(folder.state(member))], [true, true], String(user));
  }
});

test("no folder of a member is made, not its own folder either, where the entry names a user this machine does not have", async () => {
  const { root, folder } = await boardGranting('no-such-user-here-x9');
  for (const made of [folder.outbox(member), folder.state(member), path.dirname(folder.heartbeat(member))]) {
    await assert.rejects(makeBoardFolder(root, made), { code: 'bad-grants' });
  }
  assert.equal(await exists(path.dirname(folder.outbox(member))), false);
});

test("the folders that are no member's, the forwarders' and the members' shared folders among them, are made whoever the grants name", async () => {
  const { root, folder } = await boardGranting('no-such-user-here-x9');
  for (const made of [folder.forwarders, path.dirname(folder.outbox(member))]) await makeBoardFolder(root, made);
  assert.deepEqual([await exists(folder.forwarders), await exists(path.dirname(folder.outbox(member)))], [true, true]);
});
