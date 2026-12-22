import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { endWithItsDescendants, startWatched } from '../run-board.mjs';
import { recordingOf } from '../../values/harness-events.mjs';
import { NO_CASE, settles } from '../../values/watchdog.mjs';

const HOST = new URL('host.mjs', import.meta.url).href;

/**
 * A pi session run by the stand-in host (`host.mjs`), with `extension` loaded and `env` as pi's
 * environment, in a process of its own that its extension's children have as their parent. Its
 * session is `session`, by default the one pi's recorded `session_start` named.
 *
 * - `replay(recording, fields)` gives the extension pi's recorded event (`recordingOf('pi', recording)`),
 *   with `fields` set over it, and resolves once its handlers have, as pi awaits them; it rejects
 *   where the host ended first, with what it said on standard error, and where the handlers have not
 *   resolved within the watchdog, naming the event.
 * - `said` holds what the host has written: each `{ sent, options }` and `{ notified, type }`.
 * - `endInput()` closes the host's standard input, as pi's session ending does, after which the host
 *   ends once nothing holds it; `exited` resolves as it ends.
 * - `stop()` ends the host and every process it started that still runs, such as the session's
 *   receivers, and resolves once each has ended, so none writes to the board after the case; `pid`
 *   names the host's process.
 */
export async function startPiSession({ extension, env, session = recordingOf('pi', 'session_start').sessionId }) {
  const host = await startWatched(process.execPath, [hostOf(extension, session)], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const said = [];
  const replayed = [];
  let stderr = '';
  host.child.stderr.on('data', (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: host.child.stdout });
  lines.on('line', (line) => {
    const value = JSON.parse(line);
    if ('replayed' in value) replayed.shift()?.resolve();
    else said.push(value);
  });
  const ended = once(host.child, 'exit').then(() => { for (const waiter of replayed.splice(0)) waiter.reject(new Error(`the pi host ended: ${stderr}`)); });
  const replay = (recording, fields = {}) => settles(NO_CASE, new Promise((resolve, reject) => {
    replayed.push({ resolve, reject });
    host.child.stdin.write(`${JSON.stringify({ ...recordingOf('pi', recording).event, ...fields })}\n`);
  }), `pi's handlers for ${recording} resolve`);
  return { replay, said, pid: host.pid, endInput: () => host.child.stdin.end(), exited: ended, stop: async () => { await endWithItsDescendants(host); await ended; } };
}

let hosts;
/** The temporary folder of the run's host modules, removed as the run ends. */
function hostsFolder() {
  if (hosts === undefined) {
    hosts = mkdtempSync(path.join(tmpdir(), 'board-pi-host-'));
    process.on('exit', () => rmSync(hosts, { recursive: true, force: true }));
  }
  return hosts;
}

/** A module, in the run's folder of host modules, that hosts `extension`'s default export as pi would, as `session`. */
function hostOf(extension, session) {
  const folder = mkdtempSync(path.join(hostsFolder(), 'host-'));
  const entry = path.join(folder, 'pi.mjs');
  writeFileSync(entry, `import factory from ${JSON.stringify(pathToFileURL(extension).href)};\nimport { hostPi } from ${JSON.stringify(HOST)};\nawait hostPi(factory, ${JSON.stringify(session)});\n`);
  return entry;
}
