import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf } from '../src/local/board-folders.mjs';
import { commitWakeRecord, readWakeRecord } from '../src/local/wake-records.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, lastWakeOf, withWake } from '../src/wake-record.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newFolder = scratchFolders('wake-records-');
/** The instant the commits' temporary files are stamped with, taken from no clock. */
const now = () => 1_700_000_000_000;
const session = SessionId.parse('the-session');
const wokenAt = (at) => withWake(EMPTY_WAKE_RECORD, { session, ids: [], at }, new Set());
/** The own folders of a member of a fresh board whose grants name no user, which every process may touch. */
const newOwnFolders = async () => ownFoldersOf(boardFolder(await newFolder()), MemberId.parse('run/critic'));

test('a commit on a version that other commits have since passed over is refused, however many came between', async () => {
  const own = await newOwnFolders();
  const commitAt = async (at) => commitWakeRecord(own, (await readWakeRecord(own)).version, wokenAt(at), now);
  const beforeAny = await readWakeRecord(own);
  assert.equal(await commitAt(1), true);
  const afterOne = await readWakeRecord(own);
  for (const at of [2, 3]) assert.equal(await commitAt(at), true);
  for (const stale of [beforeAny, afterOne]) assert.equal(await commitWakeRecord(own, stale.version, wokenAt(9), now), false, String(stale.version));
  assert.equal(lastWakeOf((await readWakeRecord(own)).record), 3);
});
