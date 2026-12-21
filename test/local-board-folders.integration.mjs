import { eventually, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { temporaryNameFor } from '../src/local/files.mjs';
import { BOARD_FORM } from '../src/board-form.mjs';
import { boardFolderInThisForm } from '../src/local/folder-opening.mjs';
import { clearStaleInOwnFolders, makeBoardFolder, makeOwnFolder, ownFoldersOf, removeInOwnFolder, writeInBoard, writeInOwnFolder } from '../src/local/board-folders.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { commitWakeRecord, readWakeRecord } from '../src/local/wake-records.mjs';
import { EMPTY_WAKE_RECORD } from '../src/wake-record.mjs';
import { ASKS, requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { longestMemberId, MemberId } from '../src/member-id.mjs';
import { isStopped, runBoard, valueOf } from './support/places/run-board.mjs';
import { endBoardProcesses } from './support/places/local/started-forwarders.mjs';
import { startStoppedAtNoForm } from './support/places/local/stopped-reader.mjs';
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
  await assert.rejects(commitWakeRecord(copied, -1, EMPTY_WAKE_RECORD, systemTiming.clock.now), TypeError);
  await assert.rejects(readWakeRecord(copied), TypeError);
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

/** Every file and folder under `root`, each with its text where it is a file, and its mode and time of change. */
async function everythingUnder(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const seen = {};
  for (const entry of entries) {
    const file = path.join(entry.parentPath, entry.name);
    const { mode, mtimeMs } = await stat(file);
    seen[path.relative(root, file)] = { mode, mtimeMs, text: entry.isFile() ? await readFile(file, 'utf8') : undefined };
  }
  return seen;
}

/** How many of a new board's first commands the race case starts at once. */
const FIRST_COMMANDS = 24;

test("a new board's first commands, started at once, each opening the board and then writing in it, are none refused, and leave the folder named this build's form, readable by every user, with no temporary", async () => {
  const root = path.join(await newBoard(), 'board');
  const folder = boardFolder(root);
  const commands = Array.from({ length: FIRST_COMMANDS }, async (_, index) => {
    await boardFolderInThisForm(root, systemTiming.clock.now);
    const own = await ownFoldersOf(folder, MemberId.parse(`run/member-${index}`));
    await writeInOwnFolder(own, path.join(own.outbox, 'a.json'), '{}', systemTiming.clock.now);
  });
  const refused = (await Promise.allSettled(commands)).filter(({ status }) => status === 'rejected').map(({ reason }) => reason.message);
  assert.deepEqual(refused, []);
  const named = await everythingUnder(root);
  assert.equal(named.form?.text, BOARD_FORM);
  assert.equal(named.form.mode & 0o444, 0o444, 'the form is readable by every user');
  assert.deepEqual(Object.keys(named).filter((name) => name.endsWith('.tmp')), []);
});

/**
 * The mode the race case gives the board's forwarders folder: no forwarder its command starts can
 * take the lease there, so none runs on, writing in the folder, past the case.
 */
const FORWARDERS_CLOSED_SO_NONE_STARTS = 0o555;

test("a command that found a new board's folder naming no form, held there while another names the board and writes in it, then opens the board and is not refused", async (t) => {
  const home = await newBoard();
  const root = path.join(home, 'board');
  const folder = boardFolder(root);
  await mkdir(root);
  await mkdir(folder.forwarders, { mode: FORWARDERS_CLOSED_SO_NONE_STARTS });
  await writeInBoard(root, path.join(folder.grants, 't.json'), JSON.stringify({ members: { 'run/builder': {}, 'run/critic': {} } }), systemTiming.clock.now);
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ adapter: 'local', folder: root }));
  const command = await startStoppedAtNoForm(root, { ...process.env, BOARD_CONFIG: config }, ['heartbeat', '--as', 'run/critic']);
  const chunks = [];
  command.child.stdout.on('data', (chunk) => chunks.push(chunk));
  try {
    await eventually(t.signal, () => isStopped(command.pid), Boolean, 'the command stops once it finds the folder naming no form');
    await boardFolderInThisForm(root, systemTiming.clock.now);
    const own = await ownFoldersOf(folder, member);
    await writeInOwnFolder(own, path.join(own.outbox, 'a.json'), '{}', systemTiming.clock.now);
    command.kill('SIGCONT');
    await command.exited;
    const answer = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(answer.refused, undefined, JSON.stringify(answer));
  } finally {
    command.kill('SIGCONT');
    await command.stop();
    await chmod(folder.forwarders, 0o755);
    await endBoardProcesses(root);
  }
});

test("a board folder an earlier build made, holding a board and naming no form, is refused bad-record by a member's command and by the forwarder, and nothing in it is written", async () => {
  const home = await newBoard();
  const root = path.join(home, 'board');
  const folder = boardFolder(root);
  for (const [file, text] of [[folder.record, 'an earlier record'], [folder.views.mark, 'an earlier mark'], [path.join(folder.outbox(member), 'a.json'), '{}'], [path.join(folder.grants, 't.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } })]]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ adapter: 'local', folder: root }));
  const env = { ...process.env, BOARD_CONFIG: config };
  const before = await everythingUnder(root);
  for (const args of [['post', '--from', 'run/builder', '--to', 'run/critic', 'hello'], ['forward']]) {
    const { status, value } = valueOf(await runBoard(args, env));
    assert.deepEqual([status, value.refused], [1, 'bad-record'], `${args[0]}: ${value.why}`);
    assert.equal(value.why, `the board folder ${root} holds a board but names no form for it, as one an earlier build made does: this build does not read it, so start a new board folder`, args[0]);
    assert.deepEqual(await everythingUnder(root), before, args[0]);
  }
});

/** Folders that are often empty and owned by root, looked at in turn: macOS has `/var/empty`, Debian several of the others. */
const CANDIDATE_FOLDERS = ['/var/empty', '/srv', '/mnt', '/media', '/opt'];

/** Why `folder` is not an empty folder another user owns and this user may not write in, or undefined where it is one. */
function whyNotAnothersEmptyFolder(folder) {
  try {
    if (statSync(folder).uid === userInfo().uid) return `${folder} is this user's own`;
    if (readdirSync(folder).length > 0) return `${folder} is not empty`;
  } catch (error) {
    return `${folder}: ${error.message}`;
  }
  try {
    accessSync(folder, constants.W_OK);
    return `${folder} is writable by this user`;
  } catch {
    return undefined;
  }
}

/** The first candidate that is an empty folder another user owns, or why none is. */
const anothersEmptyFolder = (() => {
  if (userInfo().uid === 0) return { skip: 'root may write in every folder, so no folder is another user\'s to it' };
  const reasons = [];
  for (const folder of CANDIDATE_FOLDERS) {
    const why = whyNotAnothersEmptyFolder(folder);
    if (why === undefined) return { folder };
    reasons.push(why);
  }
  return { skip: `no empty folder another user owns among those tried: ${reasons.join('; ')}` };
})();

test("a board folder another user owns that holds nothing, or one this user cannot make, is refused no-board, saying who makes it, and nothing is written", { skip: anothersEmptyFolder.skip ?? false }, async () => {
  const { folder } = anothersEmptyFolder;
  for (const root of [folder, path.join(folder, 'board')]) {
    await assert.rejects(boardFolderInThisForm(root, systemTiming.clock.now), (error) => error.code === 'no-board' && error.message === `the board folder ${root} is not made yet, and this user may not make it: the first board command or forwarder of the user who owns the folder, or who may make it where it is not there, makes it, and a member's commands use it from then on`, root);
    assert.deepEqual(readdirSync(folder), [], root);
  }
});
