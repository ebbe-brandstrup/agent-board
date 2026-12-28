import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { grantsFromTables } from '../../../../src/grants.mjs';
import { writeAtomically } from '../../../../src/local/files.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { credentialFrom } from '../../../../src/nats/credential.mjs';
import { issue } from '../../../../src/nats/installation.mjs';
import { keep } from '../../../../src/nats/keeper.mjs';
import { openNatsBoard } from '../../../../src/nats/adapter.mjs';
import { BUCKETS } from '../../../../src/nats/layout.mjs';
import { SUBJECTS } from '../../../../src/nats/subjects.mjs';
import { Kvm } from '@nats-io/kv';
import { systemTiming } from '../../values/clock.mjs';
import { afterAPass } from '../pass-marker.mjs';
import { beganWith, CASE_WAKE_INTERVAL_MS } from '../case-boards.mjs';
import { commandPath } from '../commands.mjs';
import { NO_CASE } from '../../values/watchdog.mjs';
import { allInTurn, runBoard, startWatched, stopAll, valueOf } from '../run-board.mjs';
import { asTheAccount, patientTiming } from './administrator.mjs';
import { startNatsServer } from './server.mjs';

/**
 * A NATS board for a case, on a server of its own (`startNatsServer`), or in an account it is given,
 * reached through the `board` command with `BOARD_CONFIG` naming it.
 * Each member the grants define has its credential issued as `board issue` issues it, recorded in
 * the `issued` bucket, and kept by a keeper in this process, so each member's commands reach the
 * board as that member and no other. The factory's board has the
 * local factory's shape, its wake interval included, with these differences:
 *
 * - `run(args)` runs `board` as the member its `--from` or `--as` names, where the grants define that
 *   member, and otherwise as the first member they define.
 * - `envOf(member)` names that member's keeper in `BOARD_KEEPER`.
 * - `port(member, timing, keeper?)` opens the board's port in this process as `member`, under the
 *   credential its keeper holds now, so a port is opened after every grant it acts under; `close()`
 *   closes it. `keeper` is the socket of a keeper of the case's own, such as one holding a credential
 *   minted with other permissions, in place of the member's. `openPort(member, timing, keeper?)` opens
 *   one the same way and returns `{ port, close }` at once, for a case that closes a port of its own
 *   before the board.
 * - `present(member)` resolves to whether `member` is present, as the board's port answers `present`:
 *   a port the board opens in this process as that member, once for each member asked about, under
 *   the credential its keeper holds then.
 *   A case waits for a member's presence by asking this again, since the board signals no change of
 *   presence, and a watch on the folder the local board holds it in, on macOS's FSEvents, starts
 *   late enough to miss the write; each ask goes through the port in this process, so it starts no process.
 * - `placeRecordText(member, text)` puts `text` under the member's key in the `presence` bucket,
 *   as the installation's administrator, as a board written by an earlier version holds it there.
 * - `server` is the server's keys, or the account's where the board is made in one it is given.
 * - `grant(table, name?)` writes a table into the grants folder its forwarders read, whole or not at all
 *   to a forwarder that reads it meanwhile, as every table here is written, and issues every
 *   member's credential again under the tables together; `writeGrantsText(name, text)` writes a
 *   table's text and `removeGrantsTable(name)` removes one, each issuing nothing, so each member
 *   keeps the credential it holds.
 * - `start()` starts a forwarder, `board forward --grants`, with the signing key on its standard
 *   input (another one where one runs); `stop()` stops every one; `killForwarders()` kills every
 *   one, leaving their records to lapse; `pauseForwarders()` and
 *   `holdDelivery()` stop their processes and resolve to a function that resumes them;
 *   `forwarderLines()` reads the lines the first forwarder printed.
 *
 * `leases` sets the board's lengths of time (`leases` in the configuration), such as `{ forwarder: 300 }`;
 * absent, the board's defaults. `setLeases(leases)` gives the configuration others in their place, which each
 * command and forwarder started from then on reads, and one that runs already does not. `account` is the board account the board is made in, such as an
 * account on the file's server (`natsServerPerFile`); absent, the board has a server of its own.
 *
 * @returns {Promise<object>}
 */
export async function newNatsBoard({ wakeInterval = CASE_WAKE_INTERVAL_MS, leases, account } = {}) {
  const server = account ?? await startNatsServer();
  const home = await mkdtemp(path.join(tmpdir(), 'board-nats-'));
  const config = path.join(home, 'config.json');
  const grantsFolder = path.join(home, 'grants');
  await mkdir(grantsFolder);
  const configured = { adapter: 'nats', server: server.url, issuer: server.account, wakeInterval, leases };
  const setLeases = (lengths) => writeFile(config, JSON.stringify({ ...configured, leases: lengths }));
  await setLeases(leases);
  const ports = [];
  const presencePorts = new Map();
  const tables = new Map();
  let keepers = new Map();
  let forwarders = [];
  let first;
  const allClosed = (each) => allInTurn([...each.values()].map((keeper) => keeper.close));
  const keeperOf = (member) => keepers.get(member) ?? keepers.get(first);
  const envOf = (member) => ({ ...process.env, BOARD_CONFIG: config, BOARD_STATE: path.join(home, 'state'), BOARD_KEEPER: keeperOf(member)?.socket ?? '' });
  const runAs = async (member, args, input) => valueOf(await runBoard(args, envOf(member), input));
  const named = (args) => args[args.findIndex((arg) => arg === '--from' || arg === '--as') + 1];
  const pauseForwarders = async () => {
    const paused = [...forwarders];
    for (const forwarder of paused) forwarder.kill('SIGSTOP');
    return async () => {
      for (const forwarder of paused) forwarder.kill('SIGCONT');
    };
  };
  const board = {
    server,
    config,
    grantsFolder,
    envOf,
    setLeases,
    openPort: (member, timing = systemTiming, keeper = keeperOf(member.toString())?.socket ?? '') => {
      const opened = openNatsBoard(configured, { BOARD_KEEPER: keeper }, timing);
      ports.push(opened);
      return opened;
    },
    port: (member, timing, keeper) => board.openPort(member, timing, keeper).port,
    present: (member) => {
      if (!presencePorts.has(member)) presencePorts.set(member, board.port(member));
      return presencePorts.get(member).present(MemberId.parse(member)).then(({ present }) => present);
    },
    run: (args, input) => runAs(named(args), args, input),
    runText: (args, input) => runBoard(args, envOf(named(args)), input),
    as: (member) => ({ run: (args, input) => runAs(member, args, input) }),
    placeRecordText: (member, text) => asTheAccount(server, async (nc) => {
      await (await new Kvm(nc).open(BUCKETS.presence)).put(SUBJECTS.memberKey(MemberId.parse(member)), text);
    }),
    grant: async (table, name = 'members') => {
      tables.set(name, table);
      await board.writeGrantsText(name, JSON.stringify(table));
      const grants = grantsFromTables([...tables].map(([each, written]) => ({ name: `${each}.json`, text: JSON.stringify(written) })));
      const issued = new Map();
      try {
        for (const id of grants.members.keys()) {
          const { credential } = await issue({ server: server.url, issuer: server.account }, { member: MemberId.parse(id), grants: grantsFolder, input: server.signingSeed }, patientTiming);
          issued.set(id, await keep(await credentialFrom(credential, { account: server.account })));
        }
      } catch (error) {
        await allClosed(issued);
        throw error;
      }
      const replaced = keepers;
      keepers = issued;
      first = [...issued.keys()][0];
      await allClosed(replaced);
    },
    writeGrantsText: (name, text) => writeAtomically(path.join(grantsFolder, `${name}.json`), text, systemTiming.clock.now),
    removeGrantsTable: (name) => rm(path.join(grantsFolder, `${name}.json`)),
    afterAPass: (marker) => afterAPass(board, marker),
    start: async () => {
      forwarders.push(await startForwarder({ ...process.env, BOARD_CONFIG: config, BOARD_STATE: path.join(home, 'state') }, home, { grantsFolder, signingSeed: server.signingSeed, url: server.url }));
    },
    forwarderPids: () => forwarders.map(({ pid }) => pid),
    forwarderLines: async () => (await readFile(forwarders[0].output, 'utf8')).split('\n').filter((line) => line !== '').map((line) => JSON.parse(line)),
    stop: async () => {
      const stopping = forwarders;
      forwarders = [];
      await stopAll(stopping);
    },
    killForwarders: async () => {
      for (const forwarder of forwarders) {
        forwarder.kill('SIGKILL');
        await forwarder.stop();
      }
      forwarders = [];
    },
    pauseForwarders,
    holdDelivery: pauseForwarders,
    close: () => allInTurn([
      ...ports.splice(0).map((opened) => () => opened.close()),
      () => board.stop(),
      ...[...keepers.values()].map((keeper) => () => keeper.close()),
      () => server.stop(),
      () => rm(home, { recursive: true, force: true }),
    ]),
  };
  return board;
}

/** Why a NATS member dropped from the grants is not refused a listen by them. */
const CREDENTIAL_CARRIES_GRANTS = "a NATS member listens under the credential it was issued, which carries the grants it was issued under and is refused once revoked, as the board's revocation cases show; the grants tables are the forwarder's alone, so no member's listen reads them";

newNatsBoard.capabilities = Object.freeze({ refusesImpersonation: true, refusesListenOutsideGrants: CREDENTIAL_CARRIES_GRANTS });

/** What this board verifies a sender by, where its grants entry names an operating-system user and where it does not. */
newNatsBoard.verifiesSenders = Object.freeze({ withUser: 'credential', withoutUser: 'credential' });

/**
 * Runs `board forward --watch 20 --grants <folder>` with the signing key on its standard input and its
 * output in a file, and returns once it says it is forwarding; a forwarder that begins otherwise is killed.
 */
export async function startForwarder(env, home, { grantsFolder, signingSeed, url }, signal = NO_CASE) {
  const output = path.join(home, `forwarder-${randomUUID()}.out`);
  const file = await open(output, 'w');
  const started = await startWatched(process.execPath, [commandPath('board'), 'forward', '--watch', '20', '--grants', grantsFolder], { env, stdio: ['pipe', file.fd, file.fd] });
  await file.close();
  started.child.stdin.end(signingSeed);
  try {
    await beganWith(output, started, { forwarding: url }, signal);
  } catch (error) {
    await started.stop();
    throw error;
  }
  return { output, pid: started.pid, kill: started.kill, stop: started.stop };
}
