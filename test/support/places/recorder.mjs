import { rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { loadSqlite } from '../../../src/local/sqlite.mjs';
import { commandPath } from './commands.mjs';
import { runCommand, startWatched } from './run-board.mjs';
import { RECORDER } from '../values/members.mjs';

const { DatabaseSync } = await loadSqlite();

/**
 * Runs `board-recorder` once as `member` against `board`, with `env` added to that member's
 * environment.
 *
 * @returns {Promise<{ status: number, lines: object[], stderr: string }>} its exit status and each
 *   JSON line it printed
 */
export async function recordOnce(board, { member = RECORDER, view, env = {} }) {
  const { status, stdout, stderr } = await runCommand('board-recorder', ['--as', member, ...(view === undefined ? [] : ['--view', view])], { ...board.envOf(member), ...env });
  return { status, lines: stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)), stderr };
}

/**
 * Starts `board-recorder --watch` as the recorder's member against `board`, and resolves to a
 * function that stops it, as a watched command's `stop` does.
 */
export async function recordWatching(board, view) {
  const started = await startWatched(process.execPath, [commandPath('board-recorder'), '--as', RECORDER, '--view', view, '--watch', '50'], { env: board.envOf(RECORDER), stdio: ['ignore', 'ignore', 'ignore'] });
  return started.stop;
}

/** @returns {{ messages: object[], facts: object[] }} the view's tables whole, each row as a plain object, in a fixed order */
export function viewTables(file) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = (sql) => database.prepare(sql).all().map((row) => ({ ...row }));
    return { messages: rows('SELECT * FROM messages ORDER BY id'), facts: rows('SELECT * FROM facts ORDER BY message, kind, number') };
  } finally {
    database.close();
  }
}

/** SQLite's answer to a query on a table not there yet, as in a view whose file is made before its tables. */
const NO_SUCH_TABLE = 1;
/**
 * SQLite's primary result code for a file another connection holds locked, as the recorder's
 * connection holds a view while it sets its journal mode and makes its tables, and while it closes.
 */
const BUSY = 5;
/** SQLite's answer where there is no file to open. */
const CANNOT_OPEN = 14;

/**
 * The view's tables, where the view can be read whole now. A caller waits through it for what it
 * expects the view to hold; undefined does not say whether the recorder has built the view, since
 * the recorder's connection also locks a built view while it closes.
 *
 * @returns {{ messages: object[], facts: object[] } | undefined} the view's tables, or undefined where
 *   there is no file, the file has no tables yet, or another connection holds it locked, as
 *   the recorder's does while it makes the view and while it closes
 * @throws any other failure to read it, such as a file that is no database
 */
export function viewTablesIfReadable(file) {
  try {
    return viewTables(file);
  } catch (error) {
    if (error?.errcode === CANNOT_OPEN || (error?.errcode & 0xff) === BUSY || (error?.errcode === NO_SUCH_TABLE && /no such table/.test(error.message))) return undefined;
    throw error;
  }
}

/** @returns {string[]} the ids of a thread's messages, as README's query reads the thread back from the view, in the board's order */
export function threadFromView(file, thread) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database.prepare('SELECT id FROM messages WHERE thread = ? ORDER BY place').all(thread).map(({ id }) => id);
  } finally {
    database.close();
  }
}

/** Removes a view as a person does to have it rebuilt: the file and the log SQLite keeps beside it. */
export async function removeView(file) {
  for (const suffix of ['', '-wal', '-shm']) await rm(`${file}${suffix}`, { force: true });
}

/** A stand-in OTLP/HTTP trace receiver keeping each request's JSON body; `close()` stops it. */
export async function traceReceiver() {
  const bodies = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    bodies.push(JSON.parse(body));
    response.writeHead(200).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    endpoint: `http://127.0.0.1:${server.address().port}/v1/traces`,
    spans: () => bodies.flatMap((body) => body.resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans))),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
