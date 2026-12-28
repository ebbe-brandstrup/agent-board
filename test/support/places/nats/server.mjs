import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { encodeAccount, encodeOperator, encodeUser, fmtCreds } from '@nats-io/jwt';
import { createAccount, createOperator, createUser } from '@nats-io/nkeys';
import { MAX_CONTROL_LINE_BYTES, MAX_PAYLOAD_BYTES } from '../../../../src/nats/layout.mjs';
import { provisionBoard } from '../../../../src/nats/provision.mjs';
import { allInTurn, isStopped, startWatched } from '../run-board.mjs';
import { selfSignedCertificate } from '../../values/self-signed.mjs';
import { asTheAccount, connectedAs } from './administrator.mjs';
import { heldAddress } from './held-address.mjs';
import { after, eventually, NO_CASE, settles } from '../../values/watchdog.mjs';

const UNLIMITED = { conn: -1, subs: -1, data: -1, payload: -1, imports: -1, exports: -1, wildcards: true, leaf: -1, mem_storage: -1, disk_storage: -1, streams: -1, consumer: -1 };
const seedOf = (key) => new TextDecoder().decode(key.getSeed());

/**
 * How long the server waits for a connection to prove its credential, in seconds: far longer than a
 * loaded machine takes, so no case's connection is refused for the load. The server's own default is 2.
 */
const PROOF_WAIT_S = 300;

/**
 * A NATS server of its own for one test, run by `nats-server` from the path, with one board account
 * on it (`account()` of `startedServer`). It gives that account's keys, and `pid`; `stop()` kills
 * the server by its process id and removes its folder; `pause()` stops the server's process and
 * resolves, once the system shows it stopped, to a function that resumes it and resolves once the
 * system shows it running again; `restart()` kills the server and starts it again on the same
 * store, as an operator's restart does. Its clients reach it at one address throughout, `url`, which
 * the test's process holds (`heldAddress`): while the server is down a connection there is reset, and
 * `published()` gives the subjects clients have published to there. With `tls`, it also takes
 * encrypted connections, at the same address under `tls://`, and `ca` is the file of the authority
 * its certificate is checked against.
 *
 * @param {{ provisioned?: boolean, tls?: boolean }} [options]
 * @returns {Promise<{ url: string, ca?: string, account: string, signingSeed: string, operatorSeed: string, system: string, systemUserAllowed: (subjects: string[]) => Promise<string>, admin: string, pid: number, published: () => string[], pause: Function, restart: Function, stop: Function }>}
 */
export async function startNatsServer({ provisioned = true, tls = false } = {}) {
  const address = await heldAddress();
  const teardown = [address.close];
  const stop = () => allInTurn(teardown.toReversed());
  let server;
  let board;
  try {
    server = await startedServer({ tls });
    teardown.push(server.stop);
    address.leadTo(server.url());
    board = await server.account({ provisioned });
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    ...board,
    url: address.url,
    ca: server.ca,
    get pid() {
      return server.pid;
    },
    published: address.published,
    pause: server.pause,
    restart: async () => {
      address.leadNowhere();
      await server.restart();
      address.leadTo(server.url());
    },
    stop,
  };
}

/**
 * One NATS server for the test file that calls it, started at the first `account()` and stopped once
 * the file's tests have run; call it at the top level of a test file, where `after` belongs to the
 * file. A server that could not be started fails the case that asked for it, and the next case starts one of its own.
 * Each `account()` is a board account of its own on that server, so a case given one shares no
 * stream, bucket or subject with another case's: the accounts' JetStream and subjects are kept apart
 * by the server.
 *
 * @param {{ proofWait?: number, line?: number, pending?: number }} [options] how long the server waits for a
 *   connection to prove its credential, in seconds, `PROOF_WAIT_S` by default; its `max_control_line`, in bytes, which
 *   is what the board asks of an installation by default; and its `max_pending`, the most it keeps waiting for one
 *   connection before it closes it, in bytes, the server's own by default and never less than a message may hold
 * @returns {{ account: (options?: { provisioned?: boolean }) => Promise<{ url: string, account: string, signingSeed: string, operatorSeed: string, system: string, systemUserAllowed: (subjects: string[]) => Promise<string>, admin: string, stop: () => Promise<void> }>, url: () => Promise<string> }}
 *   whose `stop()` leaves the file's server running; and `url()`, the server's address, for a case
 *   that needs no account on it
 */
export function natsServerPerFile(options) {
  let starting;
  after(async () => {
    const server = await starting?.catch(() => undefined);
    await server?.stop();
  });
  const started = () => (starting ??= startedServer(options).catch((error) => {
    starting = undefined;
    throw error;
  }));
  return {
    url: async () => (await started()).url(),
    account: async (accountOptions) => {
      const server = await started();
      return { ...(await server.account(accountOptions)), stop: async () => {} };
    },
  };
}

/**
 * A NATS server run by `nats-server` from the path: decentralised accounts under an operator made
 * for it, a system account, JetStream in a temporary folder, listening at `url()`, on a port the system
 * chooses at each start.
 * `account({ provisioned })` makes a board account on it, with a signing key and no limits, given to
 * the server through its system account, and, unless `provisioned` is false, the board's stream and
 * buckets made in it; it resolves to the keys of an installation: the account's public key and a
 * signing key's seed, the operator's seed, and the credentials of a system-account user and of a
 * board-account user with no limits; `systemUserAllowed(subjects)` makes the credential of a
 * system-account user, named `narrowed`, that may publish to `subjects` alone.
 */
async function startedServer({ proofWait = PROOF_WAIT_S, line = MAX_CONTROL_LINE_BYTES, pending, tls = false } = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), 'board-nats-'));
  const [operator, system] = [createOperator(), createAccount()];
  const operatorJwt = await encodeOperator('board-test', operator, { system_account: system.getPublicKey() });
  const systemJwt = await encodeAccount('SYS', system, { limits: { conn: -1, subs: -1, data: -1, payload: -1, imports: -1, exports: -1, wildcards: true } }, { signer: operator });
  await writeFile(path.join(folder, 'operator.jwt'), operatorJwt);
  const encrypted = tls ? await certificateIn(folder) : undefined;
  await writeFile(path.join(folder, 'server.conf'), [
    'listen: 127.0.0.1:-1',
    `authorization: { timeout: ${proofWait} }`,
    `max_payload: ${MAX_PAYLOAD_BYTES}`,
    `max_control_line: ${line}`,
    ...(pending === undefined ? [] : [`max_pending: ${pending}`]),
    `jetstream: { store_dir: ${JSON.stringify(path.join(folder, 'js'))} }`,
    `operator: ${JSON.stringify(path.join(folder, 'operator.jwt'))}`,
    `system_account: ${system.getPublicKey()}`,
    `resolver: { type: full, dir: ${JSON.stringify(path.join(folder, 'accounts'))} }`,
    `resolver_preload: { ${system.getPublicKey()}: ${JSON.stringify(systemJwt)} }`,
    ...(encrypted === undefined ? [] : ['allow_non_tls: true', `tls: { cert_file: ${JSON.stringify(encrypted.cert)}, key_file: ${JSON.stringify(encrypted.key)} }`]),
  ].join('\n'));
  let server = await launchedOr(folder, () => rm(folder, { recursive: true, force: true }));
  const systemCredential = await credentialOf('system', system, system);
  let accounts = 0;
  return {
    url: () => server.url,
    ca: encrypted?.ca,
    get pid() {
      return server.started.pid;
    },
    account: async ({ provisioned = true } = {}) => {
      accounts += 1;
      const [account, signer] = [createAccount(), createAccount()];
      const accountJwt = await encodeAccount(`BOARD-${accounts}`, account, { signing_keys: [signer.getPublicKey()], limits: UNLIMITED }, { signer: operator });
      await givenToTheServer(server.url, systemCredential, accountJwt);
      const keys = {
        url: server.url,
        account: account.getPublicKey(),
        signingSeed: seedOf(signer),
        operatorSeed: seedOf(operator),
        system: systemCredential,
        systemUserAllowed: (subjects) => credentialOf('narrowed', system, system, { pub: { allow: subjects } }),
        admin: await credentialOf('admin', account, signer),
      };
      if (provisioned) await asTheAccount(keys, (nc) => provisionBoard(nc, keys.url));
      return keys;
    },
    pause: async () => {
      const { started } = server;
      started.kill('SIGSTOP');
      await eventually(NO_CASE, () => isStopped(started.pid), Boolean, `nats-server ${started.pid} is stopped`);
      return async () => {
        started.kill('SIGCONT');
        await eventually(NO_CASE, () => isStopped(started.pid), (stopped) => !stopped, `nats-server ${started.pid} runs again`);
      };
    },
    restart: async () => {
      await killed(server.started);
      server = await launched(folder);
    },
    stop: async () => {
      await killed(server.started);
      await rm(folder, { recursive: true, force: true });
    },
  };
}

/** Writes a certificate of the server's own, its key, and the authority it is checked against into `folder`, the authority in a file of its own, which a case may take away from the server's clients alone. */
async function certificateIn(folder) {
  const files = { cert: path.join(folder, 'server.crt'), key: path.join(folder, 'server.key'), ca: path.join(folder, 'authority.crt') };
  const { cert, key } = selfSignedCertificate();
  await Promise.all([writeFile(files.cert, cert), writeFile(files.key, key), writeFile(files.ca, cert)]);
  return files;
}

/** Gives the server an account's JWT through its system account, as an operator pushes one to a full resolver. */
async function givenToTheServer(url, systemCredential, accountJwt) {
  const nc = await connectedAs({ url }, systemCredential);
  try {
    const answer = (await nc.request('$SYS.REQ.CLAIMS.UPDATE', accountJwt)).json();
    if (answer.error !== undefined) throw new Error(`the server did not take the account: ${answer.error.description}`);
  } finally {
    await nc.close();
  }
}

/** The server started on `folder`; where it cannot be, `cleanup` is run before that fails. */
async function launchedOr(folder, cleanup) {
  try {
    return await launched(folder);
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function launched(folder) {
  const started = await startWatched('nats-server', ['-c', path.join(folder, 'server.conf'), '--ports_file_dir', folder], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  started.child.stderr.on('data', (chunk) => { log = (log + chunk).slice(-4000); });
  const ports = await portsOf(folder, started, () => log);
  return { started, url: ports.nats[0] };
}

/** Kills the server, even a paused one, and resolves once it has exited. */
async function killed(started) {
  started.kill('SIGKILL');
  await settles(NO_CASE, started.exited, `nats-server ${started.pid} exits on SIGKILL`);
}

/** A credential of a user of `account` signed by `signer`, with no limits on what it may do unless `permissions` gives them. */
async function credentialOf(name, account, signer, permissions = {}) {
  const user = createUser();
  const jwt = await encodeUser(name, user, account, permissions, { signer });
  return new TextDecoder().decode(fmtCreds(jwt, user));
}

async function portsOf(folder, started, log) {
  const file = path.join(folder, `nats-server_${started.pid}.ports`);
  const ended = () => started.child.exitCode !== null || started.child.signalCode !== null;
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
