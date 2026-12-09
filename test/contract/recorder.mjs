import { rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { loadSqlite } from '../../src/local/sqlite.mjs';
import { commandPath } from '../commands.mjs';
import { runCommand, stopWithin } from '../run-board.mjs';
import { MEMBERS } from './members.mjs';

const { DatabaseSync } = await loadSqlite();

/** The recorder's member, granted to read every member of the contract's grants and to address no one. */
export const RECORDER = 'run/recorder';

export const RECORDER_GRANTS = Object.freeze({ members: { [RECORDER]: { read: Object.values(MEMBERS) } } });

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
 * Starts `board-recorder --watch` as the recorder's member against `board`, and returns a function
 * that stops it as `stopWithin` does.
 */
export function recordWatching(board, view) {
  const child = spawn(process.execPath, [commandPath('board-recorder'), '--as', RECORDER, '--view', view, '--watch', '50'], { env: board.envOf(RECORDER), stdio: 'ignore' });
  const exited = once(child, 'exit');
  return () => stopWithin(child, exited, `the watching recorder ${child.pid}`);
}

/** @returns {{ messages: object[], facts: object[] }} the view's tables whole, each row as a plain object, in a fixed order */
export function viewTables(file) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = (sql) => database.prepare(sql).all().map((row) => ({ ...row }));
    return { messages: rows('SELECT * FROM messages ORDER BY id'), facts: rows('SELECT * FROM facts ORDER BY message, kind') };
  } finally {
    database.close();
  }
}

/** The view's file is made before its tables, so a view being built has a file and no table yet. */
const NO_SUCH_TABLE = 1;
const CANNOT_OPEN = 14;

/**
 * @returns {{ messages: object[], facts: object[] } | undefined} the view's tables, or undefined while
 *   the recorder has not yet built them: the file is absent, or made and not yet given its tables
 */
export function viewTablesIfBuilt(file) {
  try {
    return viewTables(file);
  } catch (error) {
    if (error?.errcode === CANNOT_OPEN || (error?.errcode === NO_SUCH_TABLE && /no such table/.test(error.message))) return undefined;
    throw error;
  }
}

/** @returns {string[]} the ids of a thread's messages, as the view gives them by the thread's id, oldest first */
export function threadFromView(file, thread) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database.prepare('SELECT id FROM messages WHERE thread = ? ORDER BY at, id').all(thread).map(({ id }) => id);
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
