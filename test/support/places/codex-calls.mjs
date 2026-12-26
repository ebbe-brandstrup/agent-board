import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODEX_FOLDER = fileURLToPath(new URL('./codex/', import.meta.url));

/**
 * A stand-in for the `codex` command a codex receiver's hand-over runs, put first on the path: it
 * prints what `codex queue` prints once it has queued a message and exits 0, or 101 where that output
 * is a pipe nobody reads, as the real one does, and records each command line it is given with the
 * status it exits with, so a case sees the hand-over the receiver made. It is one of the stand-ins for a harness
 * that the harness suite replaces (TECH_DEBT.md).
 *
 * @param {string} folder a folder of the case's own, where the calls are logged
 * @returns {{ envOver: (env: object) => object, calls: () => Promise<{ argv: string[], status: number }[]> }}
 *   `envOver(env)` is `env` with this `codex` first on its path; `calls()` resolves to each call so far, oldest first
 */
export function codexCalls(folder) {
  const log = path.join(folder, 'codex-calls.jsonl');
  return {
    envOver: (env) => ({ ...env, PATH: `${CODEX_FOLDER}${path.delimiter}${env.PATH}`, CODEX_CALLS_LOG: log }),
    calls: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line)),
  };
}
