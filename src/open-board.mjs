import path from 'node:path';
import { asPort, PORT_OPERATIONS } from './adapter.mjs';
import { openLocalBoard } from './local/adapter.mjs';
import { forwarderStarter } from './local/forwarder-starter.mjs';
import { keptWithinLimit } from './local/forwarder-output.mjs';
import { BoardRefusal } from './refusal.mjs';
import { runForwarder } from './local/forwarding.mjs';
import { openNatsBoard } from './nats/adapter.mjs';
import { runNatsForwarder } from './nats/forwarding.mjs';
import { issue, provision, revoke } from './nats/installation.mjs';
import { runKeeper } from './nats/keeping.mjs';
import { timingOf } from './timing.mjs';

/** The local forwarder reads the grants in its board's folder, so it takes none named. */
function forwardingLocally(folder, timing, env) {
  return async ({ grants, emit, ...options }) => {
    if (grants !== undefined) throw new BoardRefusal('bad-invocation', "the local board's forwarder reads the grants in its board's folder; --grants is for a NATS board's");
    return runForwarder(folder, { ...options, emit: keptWithinLimit(emit, env), timing });
  };
}

/**
 * A local board's port that has a forwarder running before it does anything: each operation waits for
 * the one `starter.ensure()` the port makes, which starts a forwarder where none is live. `board forward`
 * does not go through the port, so a forwarder never starts another.
 */
function startingForwarder(folder, timing, { env, running }) {
  const starter = forwarderStarter(folder, { timing, env, running });
  const port = openLocalBoard(folder, timing, { starter });
  let ready;
  const ensured = () => (ready ??= starter.ensure());
  return asPort(Object.fromEntries(PORT_OPERATIONS.map((name) => [name, async (...args) => { await ensured(); return port[name](...args); }])));
}

/** The NATS forwarder reads the grants tables in the folder `--grants` names, and the account's signing key on standard input. */
function forwardingOnNats(config, timing) {
  return async ({ grants, idle, readInput, ...options }) => {
    if (idle !== undefined) throw new BoardRefusal('bad-invocation', "a NATS board's forwarder runs under its installation's supervisor and does not end idle; --idle is for the local board's");
    if (grants === undefined) throw new BoardRefusal('bad-invocation', "a NATS board's forwarder names the folder of its grants tables with --grants");
    return runNatsForwarder(config, { ...options, grants, input: await readInput(), timing });
  };
}

/** The recorder's view beside a board kept in a folder: outside it, since nothing in the board's folder is derived from its record. */
const VIEW = 'board.sqlite';

/**
 * How each adapter named in a configuration opens: its port, the long-lived process it has where
 * it has one (a board's forwarder, a NATS member's keeper), the NATS installation's own doors, where
 * the board is (its folder or server), where the recorder's view goes where the board has a place
 * beside it, and how to let it go once a command is done with it.
 */
const ADAPTERS = {
  local: ({ folder }, { env, running, timing }) => ({ port: startingForwarder(folder, timing, { env, running }), forward: forwardingLocally(folder, timing, env), where: folder, view: path.join(path.dirname(folder), VIEW), close: async () => {} }),
  nats: (config, { env, timing }) => {
    const { port, close } = openNatsBoard(config, env, timing);
    const installation = { issue: (request) => issue(config, request, timing), revoke: (request) => revoke(config, request, timing), provision: (request) => provision(config, request, timing) };
    return { port, forward: forwardingOnNats(config, timing), keep: (options) => runKeeper(config, options), installation, where: config.server, close };
  },
};

/**
 * @param {{ adapter: string, leases?: object }} config as `readConfig` returns it
 * @param {{ env: Record<string, string | undefined>, clock: import('./system-clock.mjs').Clock, running?: string }} context the process's
 *   environment, the clock everything the board does reads the time and waits on, and the file of the
 *   command that is running, whose folder holds the `board` entry a local board starts its forwarder from
 * @returns {{ port: import('./adapter.mjs').BoardPort, forward?: Function, keep?: Function, installation?: object, where: string, view?: string,
 *   close: () => Promise<void>, wakeInterval: number, timing: import('./timing.mjs').Timing }}
 *   the configured board, with its wake interval and its timing: the clock and the length of each lease
 */
export function openBoard(config, { env, clock, running = process.argv[1] }) {
  const timing = timingOf(config.leases, clock);
  return { ...ADAPTERS[config.adapter](config, { env, running, timing }), wakeInterval: config.wakeInterval, timing };
}
