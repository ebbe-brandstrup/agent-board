import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { grantsFromTables } from '../../src/grants.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { credentialFrom } from '../../src/nats/credential.mjs';
import { issue } from '../../src/nats/installation.mjs';
import { keep } from '../../src/nats/keeper.mjs';
import { systemTiming } from '../clock.mjs';
import { commandPath } from '../commands.mjs';
import { CASE_WAKE_INTERVAL_MS } from '../local/board-factory.mjs';
import { runBoard, stopAll, stopWithin, valueOf } from '../run-board.mjs';
import { startNatsServer } from './server.mjs';

const BOARD = commandPath('board');

/**
 * A board factory for the contract cases: a NATS board on a server of its own (`startNatsServer`),
 * reached through the `board` command with `BOARD_CONFIG` naming it. Each member the grants define
 * has its credential issued as `board issue` issues it, recorded in the `issued` bucket, and kept by
 * a keeper in this process, so
 * each member's commands reach the board as that member and no other. The factory's board has the
 * local factory's shape, its wake interval included, with these differences:
 *
 * - `run(args)` runs `board` as the member its `--from` or `--as` names, where the grants define that
 *   member, and otherwise as the first member they define.
 * - `envOf(member)` names that member's keeper in `BOARD_KEEPER`.
 * - `grant(table, name?)` writes a table into the grants folder its forwarders read, and issues every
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
 * absent, the board's defaults.
 *
 * @returns {Promise<object>}
 */
export async function newNatsBoard({ wakeInterval = CASE_WAKE_INTERVAL_MS, leases } = {}) {
  const server = await startNatsServer();
  const home = await mkdtemp(path.join(tmpdir(), 'board-nats-contract-'));
  const config = path.join(home, 'config.json');
  const grantsFolder = path.join(home, 'grants');
  await mkdir(grantsFolder);
  await writeFile(config, JSON.stringify({ adapter: 'nats', server: server.url, issuer: server.account, wakeInterval, leases }));
  const tables = new Map();
  let keepers = new Map();
  let forwarders = [];
  let first;
  const keeperOf = (member) => keepers.get(member) ?? keepers.get(first);
  const envOf = (member) => ({ ...process.env, BOARD_CONFIG: config, BOARD_KEEPER: keeperOf(member)?.socket ?? '' });
  const runAs = async (member, args, input) => valueOf(await runBoard(args, envOf(member), input));
  const named = (args) => args[args.findIndex((arg) => arg === '--from' || arg === '--as') + 1];
  const pauseForwarders = async () => {
    const paused = [...forwarders];
    for (const forwarder of paused) process.kill(forwarder.pid, 'SIGSTOP');
    return async () => {
      for (const forwarder of paused) process.kill(forwarder.pid, 'SIGCONT');
    };
  };
  const board = {
    server,
    config,
    grantsFolder,
    envOf,
    run: (args, input) => runAs(named(args), args, input),
    runText: (args, input) => runBoard(args, envOf(named(args)), input),
    as: (member) => ({ run: (args, input) => runAs(member, args, input) }),
    grant: async (table, name = 'contract') => {
      tables.set(name, table);
      await writeFile(path.join(grantsFolder, `${name}.json`), JSON.stringify(table));
      const grants = grantsFromTables([...tables].map(([each, written]) => ({ name: `${each}.json`, text: JSON.stringify(written) })));
      const issued = new Map();
      try {
        for (const id of grants.members.keys()) {
          const { credential } = await issue({ server: server.url, issuer: server.account }, { member: MemberId.parse(id), grants: grantsFolder, input: server.signingSeed }, systemTiming);
          issued.set(id, await keep(await credentialFrom(credential, { account: server.account })));
        }
      } catch (error) {
        for (const keeper of issued.values()) await keeper.close();
        throw error;
      }
      const replaced = keepers;
      keepers = issued;
      first = [...issued.keys()][0];
      for (const keeper of replaced.values()) await keeper.close();
    },
    writeGrantsText: (name, text) => writeFile(path.join(grantsFolder, `${name}.json`), text),
    removeGrantsTable: (name) => rm(path.join(grantsFolder, `${name}.json`)),
    start: async () => {
      forwarders.push(await startForwarder({ ...process.env, BOARD_CONFIG: config }, home, { grantsFolder, signingSeed: server.signingSeed, url: server.url }));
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
        process.kill(forwarder.pid, 'SIGKILL');
        await forwarder.stop();
      }
      forwarders = [];
    },
    pauseForwarders,
    holdDelivery: pauseForwarders,
    close: async () => {
      try {
        await board.stop();
      } finally {
        for (const keeper of keepers.values()) await keeper.close();
        await server.stop();
        await rm(home, { recursive: true, force: true });
      }
    },
  };
  return board;
}

newNatsBoard.capabilities = Object.freeze({ refusesImpersonation: true, queuesReads: true });

/** What this board verifies a sender by, where its grants entry names an operating-system user and where it does not. */
newNatsBoard.verifiesSenders = Object.freeze({ withUser: 'credential', withoutUser: 'credential' });

/**
 * Runs `board forward --watch 20 --grants <folder>` with the signing key on its standard input and its
 * output in a file, and returns once it says it is forwarding; a forwarder that begins otherwise is killed.
 */
export async function startForwarder(env, home, { grantsFolder, signingSeed, url }) {
  const output = path.join(home, `forwarder-${Date.now()}-${Math.random()}.out`);
  const file = await open(output, 'w');
  const child = spawn(process.execPath, [BOARD, 'forward', '--watch', '20', '--grants', grantsFolder], { env, stdio: ['pipe', file.fd, file.fd] });
  await file.close();
  child.stdin.end(signingSeed);
  const exited = once(child, 'exit');
  try {
    await firstLine(output, child, { forwarding: url });
  } catch (error) {
    child.kill('SIGKILL');
    await exited;
    throw error;
  }
  return {
    output,
    pid: child.pid,
    stop: () => stopWithin(child, exited, `the forwarder ${child.pid}`),
  };
}

async function firstLine(output, child, expected) {
  while (child.exitCode === null && child.signalCode === null) {
    const text = await readFile(output, 'utf8');
    if (text.includes('\n')) {
      const [line] = text.split('\n');
      if (line !== JSON.stringify(expected)) throw new Error(`the forwarder began with ${line}, not ${JSON.stringify(expected)}`);
      return;
    }
    await sleep(10);
  }
  throw new Error(`the forwarder exited before it started: ${await readFile(output, 'utf8')}`);
}
