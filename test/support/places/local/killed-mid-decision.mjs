import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { loadSqlite } from '../../../../src/local/sqlite.mjs';
import { runProcess } from '../run-board.mjs';

const STORE = new URL('../../../../src/local/record-store.mjs', import.meta.url).href;
const RECORDS = new URL('../../../../src/records.mjs', import.meta.url).href;
const IDS = new URL('../../../../src/ids.mjs', import.meta.url).href;
const MEMBER_IDS = new URL('../../../../src/member-id.mjs', import.meta.url).href;
const SYSTEM_CLOCK = new URL('../../../../src/system-clock.mjs', import.meta.url).href;
/** The instant the posts of the killed decision are stamped with, taken from no clock. */
const AT = '2026-12-08T10:00:00.000Z';
/** SQLite's extended result code for a read-only open of a database whose rollback journal is hot. */
const HOT_JOURNAL = 776;

/**
 * Leaves the local board's record as a forwarder killed mid-commit leaves it: a decision, made in a
 * process of its own through the board's record store, that records more than the connection's
 * page cache holds, so SQLite writes pages into the record before the commit and its rollback
 * journal is hot, and is killed by SIGKILL before it commits. No forwarder of the board may run
 * while it is made.
 *
 * @param {string} root the board folder, whose record is made already
 * @throws {Error} where the process was not killed, or the record's journal is not left hot
 */
export async function recordLeftByAForwarderKilledMidDecision(root) {
  const file = boardFolder(root).record;
  const killed = await runProcess(process.execPath, ['--input-type=module', '-e', killedMidDecision(file)], { env: process.env });
  if (killed.signal !== 'SIGKILL') throw new Error(`the decision's process was not killed mid-commit: exit ${killed.status}, ${killed.stderr}`);
  const opened = await readOnlyOpenOf(file);
  if (opened !== HOT_JOURNAL) throw new Error(`the record's rollback journal is not left hot: a read-only open gives ${opened}`);
}

function killedMidDecision(file) {
  return `
    const { openRecordForWriting } = await import(${JSON.stringify(STORE)});
    const { newPost } = await import(${JSON.stringify(RECORDS)});
    const { BoardId } = await import(${JSON.stringify(IDS)});
    const { MemberId } = await import(${JSON.stringify(MEMBER_IDS)});
    const { systemClock } = await import(${JSON.stringify(SYSTEM_CLOCK)});
    const [from, to, at] = [MemberId.parse('run/builder'), MemberId.parse('run/critic'), ${JSON.stringify(AT)}];
    function* records() {
      for (let index = 0; index < 8; index += 1) yield newPost({ id: BoardId.fresh(systemClock), from, to, text: 'x'.repeat(1024 * 1024), verifiedBy: 'grants-alone', at, threadOf: () => undefined });
      process.kill(process.pid, 'SIGKILL');
    }
    await openRecordForWriting(${JSON.stringify(file)}, { clock: systemClock }).decide(() => ({ outcome: 'recorded', records: records() }));
  `;
}

/** The extended result code a plain read-only open of the record ends with, or `'read'` where it reads. */
async function readOnlyOpenOf(file) {
  const { DatabaseSync } = await loadSqlite();
  try {
    const database = new DatabaseSync(file, { readOnly: true });
    database.prepare('SELECT count(*) FROM posts').get();
    database.close();
    return 'read';
  } catch (error) {
    return error.errcode;
  }
}
