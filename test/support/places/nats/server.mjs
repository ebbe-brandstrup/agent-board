import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { encodeAccount, encodeOperator, encodeUser, fmtCreds } from '@nats-io/jwt';
import { connect } from '@nats-io/transport-node';
import { credsAuthenticator } from '@nats-io/nats-core';
import { createAccount, createOperator, createUser } from '@nats-io/nkeys';
import { MAX_CONTROL_LINE_BYTES, MAX_PAYLOAD_BYTES } from '../../../../src/nats/layout.mjs';
import { provisionBoard } from '../../../../src/nats/provision.mjs';
import { startSupervised } from '../run-board.mjs';
import { eventually, NO_CASE, settles } from '../../values/watchdog.mjs';

const UNLIMITED = { conn: -1, subs: -1, data: -1, payload: -1, imports: -1, exports: -1, wildcards: true, leaf: -1, mem_storage: -1, disk_storage: -1, streams: -1, consumer: -1 };
const seedOf = (key) => new TextDecoder().decode(key.getSeed());

/**
 * A NATS server of its own for one test, run by `nats-server` from the path: decentralised accounts
 * under an operator made for it, one account for the board with a signing key, JetStream in a
 * temporary folder, listening on a port the system chooses, and, unless `provisioned` is false, the
 * board's stream and buckets made in it. It gives the keys of an installation: the account's public
 * key and a signing key's seed, the operator's seed, and the credentials of a system-account user
 * and of a board-account user with no limits. `stop()` kills the server by its process id and
 * removes the folder; `pause()` stops the server's process and resolves to a function that resumes it;
 * `restart()` kills the server and starts it again on the same port and store, as an operator's
 * restart does.
 *
 * @param {{ provisioned?: boolean }} [options]
 * @returns {Promise<{ url: string, account: string, signingSeed: string, operatorSeed: string, system: string, admin: string, pid: number, pause: Function, restart: Function, stop: Function }>}
 */
export async function startNatsServer({ provisioned = true } = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), 'board-nats-'));
  const [operator, system, account, signer] = [createOperator(), createAccount(), createAccount(), createAccount()];
  const operatorJwt = await encodeOperator('board-test', operator, { system_account: system.getPublicKey() });
  const systemJwt = await encodeAccount('SYS', system, { limits: { conn: -1, subs: -1, data: -1, payload: -1, imports: -1, exports: -1, wildcards: true } }, { signer: operator });
  const accountJwt = await encodeAccount('BOARD', account, { signing_keys: [signer.getPublicKey()], limits: UNLIMITED }, { signer: operator });
  await writeFile(path.join(folder, 'operator.jwt'), operatorJwt);
  await writeFile(path.join(folder, 'server.conf'), [
    'listen: 127.0.0.1:-1',
    `max_payload: ${MAX_PAYLOAD_BYTES}`,
    `max_control_line: ${MAX_CONTROL_LINE_BYTES}`,
    `jetstream: { store_dir: ${JSON.stringify(path.join(folder, 'js'))} }`,
    `operator: ${JSON.stringify(path.join(folder, 'operator.jwt'))}`,
    `system_account: ${system.getPublicKey()}`,
    `resolver: { type: full, dir: ${JSON.stringify(path.join(folder, 'accounts'))} }`,
    `resolver_preload: { ${system.getPublicKey()}: ${JSON.stringify(systemJwt)}, ${account.getPublicKey()}: ${JSON.stringify(accountJwt)} }`,
  ].join('\n'));
  let server = await launched(folder);
  const url = server.url;
  const running = {
    url,
    account: account.getPublicKey(),
    signingSeed: seedOf(signer),
    operatorSeed: seedOf(operator),
    system: await credentialOf('system', system, system),
    admin: await credentialOf('admin', account, signer),
    get pid() {
      return server.started.pid;
    },
    pause: async () => {
      server.started.kill('SIGSTOP');
      return async () => { server.started.kill('SIGCONT'); };
    },
    restart: async () => {
      await killed(server.started);
      const port = new URL(url).port;
      const conf = path.join(folder, 'server.conf');
      await writeFile(conf, (await readFile(conf, 'utf8')).replace(/^listen: .*$/m, `listen: 127.0.0.1:${port}`));
      server = await launched(folder);
    },
    stop: async () => {
      await killed(server.started);
      await rm(folder, { recursive: true, force: true });
    },
  };
  if (!provisioned) return running;
  try {
    await provisionedAs(url, running.admin);
  } catch (error) {
    await running.stop();
    throw error;
  }
  return running;
}

async function launched(folder) {
  const started = await startSupervised('nats-server', ['-c', path.join(folder, 'server.conf'), '--ports_file_dir', folder], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  started.supervisor.stderr.on('data', (chunk) => { log = (log + chunk).slice(-4000); });
  const ports = await portsOf(folder, started, () => log);
  return { started, url: ports.nats[0] };
}

/** Kills the server, even a paused one, and resolves once it has exited. */
async function killed(started) {
  started.kill('SIGKILL');
  await settles(NO_CASE, started.exited, `nats-server ${started.pid} exits on SIGKILL`);
}

/** A credential of a user of `account` with no limits on what it may do, signed by `signer`. */
async function credentialOf(name, account, signer) {
  const user = createUser();
  const jwt = await encodeUser(name, user, account, {}, { signer });
  return new TextDecoder().decode(fmtCreds(jwt, user));
}

async function provisionedAs(url, credential) {
  const nc = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(credential)) });
  try {
    await provisionBoard(nc);
  } finally {
    await nc.close();
  }
}

async function portsOf(folder, started, log) {
  const file = path.join(folder, `nats-server_${started.pid}.ports`);
  const ended = () => started.supervisor.exitCode !== null || started.supervisor.signalCode !== null;
  const ports = await eventually(NO_CASE, () => portsIn(file), (written) => written.nats?.length > 0 || ended(), 'nats-server writes the ports it listens on, or exits');
  if (!(ports.nats?.length > 0)) throw new Error(`nats-server exited before it listened: ${log()}`);
  return ports;
}

/** @returns {Promise<{ nats?: string[] }>} the ports the server wrote it listens on; none while it has written no whole file */
async function portsIn(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return {};
  }
}
