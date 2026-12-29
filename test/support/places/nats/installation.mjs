import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GRANTS } from '../../values/members.mjs';
import { eventually, NO_CASE, settles } from '../../values/watchdog.mjs';
import { commandPath } from '../commands.mjs';
import { allInTurn, runBoard, saidIn, startWatched, valueOf } from '../run-board.mjs';
import { startForwarder } from './board-factory.mjs';
import { natsServerPerFile } from './server.mjs';

/**
 * NATS installations as their operator sees them, each a board account of its own on the file's
 * one server (`natsServerPerFile`). Call it at the top level of a test file, where the server's
 * `after` belongs to the file.
 *
 * Each installation, made by `(t, options)` for the case `t`, holds `GRANTS` in its grants folder
 * and a configuration naming its server; `options` is the account's, so `{ provisioned: false }`
 * leaves it bare. It gives `server`, the account's keys; `env`, the environment its commands run
 * with, naming no keeper; `grants`, the grants folder; `run(args, input, extra)`, which runs `board`
 * with `input` on its standard input and `extra` added to `env`, and resolves to its exit status and
 * JSON value; `forward()`, which starts `board forward` on it; `issued(member, signingSeed)`, which runs
 * `board issue` for `member` under the account signing key `signingSeed`, and resolves to the line it
 * printed; and `keep(issued)`, which starts `board keep` with that line on its standard input (see `keeper`).
 *
 * Once the case ends, what the installation started is stopped in the reverse of the order it was
 * started, each step whatever the steps before it did, and its folder is removed last.
 *
 * @param {{ line?: number }} [serverOptions] the file's server's own, as `natsServerPerFile` takes them
 * @returns {(t: { after: Function }, options?: { provisioned?: boolean }) => Promise<object>}
 */
export function natsInstallations(serverOptions) {
  const natsServer = natsServerPerFile(serverOptions);
  return async (t, options) => {
    const server = await natsServer.account(options);
    const home = await mkdtemp(path.join(tmpdir(), 'board-nats-installation-'));
    const teardown = [() => rm(home, { recursive: true, force: true })];
    t.after(() => allInTurn(teardown.toReversed()));
    const config = path.join(home, 'config.json');
    await writeFile(config, JSON.stringify({ adapter: 'nats', server: server.url, issuer: server.account }));
    const grants = path.join(home, 'grants');
    await mkdir(grants);
    await writeFile(path.join(grants, 'members.json'), JSON.stringify(GRANTS));
    const env = { ...process.env, BOARD_CONFIG: config, BOARD_STATE: path.join(home, 'state'), BOARD_KEEPER: '' };
    const run = async (args, input, extra = {}) => valueOf(await runBoard(args, { ...env, ...extra }, { stdin: input }));
    const forward = async () => {
      const forwarder = await startForwarder(env, home, { grantsFolder: grants, signingSeed: server.signingSeed, url: server.url });
      teardown.push(forwarder.stop);
      return forwarder;
    };
    const issued = async (member, signingSeed) => {
      const { status, stdout, stderr } = await runBoard(['issue', '--as', member, '--grants', grants], env, { stdin: signingSeed });
      if (status !== 0) throw new Error(`board issue gave ${member} no credential (exit ${status}): ${stdout}${stderr}`);
      return stdout;
    };
    const keep = async (line) => {
      const kept = await keeper(env, line);
      teardown.push(kept.stop);
      return kept;
    };
    return { server, env, grants, run, forward, issued, keep };
  };
}

/**
 * Runs `board keep` with `issued`, what `board issue` printed, on its standard input, and resolves once it
 * names its socket, to its first line as `first`; `stop()` ends it as a session's end would, so it removes its folder,
 * and resolves to its exit status and last line, the same answer however often it is called.
 *
 * @throws where `board keep` exits before it names its socket, naming its exit status and what it
 *   wrote, or does not name it within the watchdog's time; either way it has ended by then
 */
async function keeper(env, issued) {
  const started = await startWatched(process.execPath, [commandPath('board'), 'keep'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const { child } = started;
  child.stdin.end(issued);
  const output = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) {
    child[stream].setEncoding('utf8');
    child[stream].on('data', (chunk) => { output[stream] += chunk; });
  }
  const closed = once(child, 'close');
  const first = await socketNamed(started, output, closed).catch(async (error) => {
    await started.stop();
    throw error;
  });
  let stopping;
  const stop = async () => {
    started.kill('SIGTERM');
    const [status] = await settles(NO_CASE, closed, `the keeper ${started.pid} exits on SIGTERM`);
    return { status, last: saidIn(output.stdout.trimEnd().split('\n').at(-1)) };
  };
  return { first, stop: () => (stopping ??= stop()) };
}

/** The keeper's first line, once it has written it; throws, naming its exit status and what it wrote, where it ends first. */
async function socketNamed({ pid, child }, output, closed) {
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  await eventually(NO_CASE, () => output.stdout, (written) => written.includes('\n') || ended(), 'the keeper names its socket, or exits');
  if (output.stdout.includes('\n')) return saidIn(output.stdout.split('\n')[0]);
  await settles(NO_CASE, closed, `the keeper ${pid} has ended`);
  throw new Error(`board keep exited ${child.exitCode ?? child.signalCode} before it named its socket: ${output.stdout}${output.stderr}`);
}
