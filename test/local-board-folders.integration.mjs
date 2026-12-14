import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { access, mkdir, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { temporaryNameFor } from '../src/local/files.mjs';
import { clearStaleInOwnFolders, makeBoardFolder, makeOwnFolder, ownFoldersOf, removeInOwnFolder, writeInBoard, writeInOwnFolder } from '../src/local/board-folders.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { commitWakeRecord, readWakeRecord } from '../src/local/wake-records.mjs';
import { EMPTY_WAKE_RECORD } from '../src/wake-record.mjs';
import { ASKS, requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { longestMemberId, MemberId } from '../src/member-id.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { systemTiming, virtualClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

const newDeep = scratchFolders('deep-');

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

test("the longest member id's deepest file, a request's temporary file, is made under a board folder as long as the path leaves room for", async () => {
  const request = requestFileName({ message: BoardId.fresh(systemClock), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) });
  const underBoard = path.join('members', ...longestMemberId().toPath(), '.outbox', temporaryNameFor(request, virtualClock().now()));
  const boardLength = PATH_MAX - 1 - underBoard.length - 1;
  const root = await folderOfLength(boardLength);
  assert.equal(root.length, boardLength);
  const own = await ownFoldersOf(boardFolder(root), longestMemberId());
  const file = path.join(own.outbox, request);
  await writeInOwnFolder(own, file, '{}', systemTiming.clock.now);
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

test("a member's own folders are had, and its outbox and state made, where the entry names the user running, or no user", async () => {
  for (const user of [userInfo().username, undefined]) {
    const { folder } = await boardGranting(user);
    const own = await ownFoldersOf(folder, member);
    await makeOwnFolder(own, own.outbox);
    await makeOwnFolder(own, own.state);
    assert.deepEqual([await exists(folder.outbox(member)), await exists(folder.state(member))], [true, true], String(user));
  }
});

test("a member's own folders are refused, nothing of the member's made, where the entry names another user, or one this machine does not have", async () => {
  for (const [user, code] of [['root', 'not-granted'], ['no-such-user-here-x9', 'bad-grants']]) {
    const { folder } = await boardGranting(user);
    await assert.rejects(ownFoldersOf(folder, member), { code }, user);
    assert.equal(await exists(path.dirname(folder.outbox(member))), false, user);
  }
});

test("a member's own folders are never made as a board folder, whoever the grants name", async () => {
  const { root, folder } = await boardGranting(undefined);
  for (const made of [folder.outbox(member), folder.state(member), path.join(folder.outbox(member), 'inside')]) {
    await assert.rejects(makeBoardFolder(root, made), TypeError, made);
    await assert.rejects(writeInBoard(root, path.join(made, 'file.json'), '{}', systemTiming.clock.now), TypeError, made);
  }
  assert.equal(await exists(path.dirname(folder.outbox(member))), false);
});

test("a member's folders are touched only through the own folders ownFoldersOf gives, not through an object of the same paths, nor for another member", async () => {
  const { folder } = await boardGranting(undefined);
  const own = await ownFoldersOf(folder, member);
  const copied = { ...own };
  await assert.rejects(makeOwnFolder(copied, own.outbox), TypeError);
  await assert.rejects(writeInOwnFolder(copied, own.memberRecord, '{}', systemTiming.clock.now), TypeError);
  await assert.rejects(writeIntoOutbox(copied, { name: 'a.json', text: '{}' }, { now: systemTiming.clock.now }), TypeError);
  await assert.rejects(commitWakeRecord(copied, -1, EMPTY_WAKE_RECORD, { clock: systemTiming.clock }), TypeError);
  await assert.rejects(readWakeRecord(copied, { clock: systemTiming.clock }), TypeError);
  await assert.rejects(makeOwnFolder(own, folder.outbox(MemberId.parse('run/critic'))), TypeError);
  await assert.rejects(makeOwnFolder(own, path.dirname(own.outbox)), TypeError);
  assert.equal(await exists(path.dirname(folder.outbox(member))), false);
});

test("a file in a member's folders is removed, and its stale temporaries cleared, only through the own folders ownFoldersOf gives, and only inside that member's folders", async () => {
  const { folder } = await boardGranting(undefined);
  const own = await ownFoldersOf(folder, member);
  const other = await ownFoldersOf(folder, MemberId.parse('run/critic'));
  const kept = path.join(own.outbox, 'kept.json');
  const stale = path.join(own.outbox, temporaryNameFor('old.json', 0));
  const othersFile = path.join(other.outbox, 'theirs.json');
  for (const file of [kept, stale, othersFile]) await writeInOwnFolder(file.startsWith(other.outbox) ? other : own, file, '{}', systemTiming.clock.now);
  const copied = { ...own };
  await assert.rejects(removeInOwnFolder(copied, kept), TypeError);
  await assert.rejects(clearStaleInOwnFolders(copied, Number.MAX_SAFE_INTEGER, 1), TypeError);
  await assert.rejects(removeInOwnFolder(own, othersFile), TypeError);
  assert.deepEqual([await exists(kept), await exists(stale), await exists(othersFile)], [true, true, true]);
  await clearStaleInOwnFolders(own, Number.MAX_SAFE_INTEGER, 1);
  await removeInOwnFolder(own, kept);
  assert.deepEqual([await exists(kept), await exists(stale), await exists(othersFile)], [false, false, true]);
});

test("the folders that are no member's, the forwarders' and the members' shared folders among them, are made whoever the grants name", async () => {
  const { root, folder } = await boardGranting('no-such-user-here-x9');
  for (const made of [folder.forwarders, path.dirname(folder.outbox(member))]) await makeBoardFolder(root, made);
  assert.deepEqual([await exists(folder.forwarders), await exists(path.dirname(folder.outbox(member)))], [true, true]);
});

test('folders are made with the modes that let the file system refuse one member writing as another (modes asserted; one OS user cannot exercise the refusal)', async (t) => {
  const board = await newLocalBoard();
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'modes']);
  await board.run(['listen', '--as', MEMBERS.critic]);
  await board.run(['heartbeat', '--as', MEMBERS.critic]);
  const modeAt = async (...parts) => (await stat(path.join(board.folder, ...parts))).mode & 0o7777;
  assert.equal(await modeAt(), 0o755);
  for (const parts of [['members'], ['members', 'run'], ['members', 'run', 'builder']]) assert.equal(await modeAt(...parts), 0o1777, parts.join('/'));
  for (const parts of [['members', 'run', 'builder', '.outbox'], ['members', 'run', 'critic', '.outbox'], ['members', 'run', 'critic', '.state']]) {
    assert.equal(await modeAt(...parts), 0o755, parts.join('/'));
  }
  assert.equal(await modeAt('record.sqlite') & 0o444, 0o444, 'the record is readable by every user');
});
