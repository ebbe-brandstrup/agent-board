import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const SQLITE = new URL('../src/local/sqlite.mjs', import.meta.url).href;
const run = (script) => spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });

test("opening a database prints nothing to standard error, while any other warning, even one emitted as it loads, is still printed", () => {
  const quiet = run(`const { DatabaseSync } = await (await import(${JSON.stringify(SQLITE)})).loadSqlite(); new DatabaseSync(':memory:').close();`);
  assert.deepEqual([quiet.status, quiet.stdout, quiet.stderr], [0, '', '']);
  const other = run(`const loading = (await import(${JSON.stringify(SQLITE)})).loadSqlite(); process.emitWarning('another feature', 'ExperimentalWarning'); await loading;`);
  assert.match(other.stderr, /another feature/);
});
