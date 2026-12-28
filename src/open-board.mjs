import { openLocalBoard } from './local/adapter.mjs';
import { BoardRefusal } from './refusal.mjs';
import { runForwarder } from './local/forwarding.mjs';
import { openNatsBoard } from './nats/adapter.mjs';
import { runNatsForwarder } from './nats/forwarding.mjs';
import { issue, provision, revoke } from './nats/installation.mjs';
import { runKeeper } from './nats/keeping.mjs';
import { timingOf } from './timing.mjs';
import { defaultViewOf } from './recorder/view-file.mjs';

/** The local forwarder reads the grants in its board's folder, so it takes none named. */
function forwardingLocally(folder, timing) {
  return async ({ grants, ...options }) => {
    if (grants !== undefined) throw new BoardRefusal('bad-invocation', "the local board's forwarder reads the grants in its board's folder; --grants is for a NATS board's");
    return runForwarder(folder, { ...options, timing });
  };
}

/** The NATS forwarder reads the grants tables in the folder `--grants` names, and the account's signing key on standard input. */
function forwardingOnNats(config, timing) {
  return async ({ grants, idle, readInput, ...options }) => {
    if (idle !== undefined) throw new BoardRefusal('bad-invocation', "a NATS board's forwarder runs under its installation's supervisor and does not end idle; --idle is for the local board's");
    if (grants === undefined) throw new BoardRefusal('bad-invocation', "a NATS board's forwarder names the folder of its grants tables with --grants");
    return runNatsForwarder(config, { ...options, grants, input: await readInput(), timing });
  };
}

/**
 * How each adapter named in a configuration opens: its port, the long-lived process it has where
 * it has one (a board's forwarder, a NATS member's keeper), the NATS installation's own doors, where
 * the board is (its folder or server), where the recorder's view goes where the board has a place
 * beside it, and how to let it go once a command is done with it. A local board's port asks for its
 * forwarder (`openLocalBoard`); `board forward` does not go through the port, so a forwarder never
 * starts another. A NATS board's forwarder runs under its installation's supervisor, and the NATS
 * adapter does not take the running command's file, which a local board starts its forwarder from.
 */
const ADAPTERS = {
  local: ({ folder }, { env, running, timing }) => ({ ...openLocalBoard(folder, timing, { env, running }), forward: forwardingLocally(folder, timing), where: folder, view: defaultViewOf(folder) }),
  nats: (config, { env, timing }) => {
    const { port, close } = openNatsBoard(config, env, timing);
    const installation = { issue: (request) => issue(config, request, timing), revoke: (request) => revoke(config, request, timing), provision: (request) => provision(config, request, timing) };
    return { port, forward: forwardingOnNats(config, timing), keep: (options) => runKeeper(config, options), installation, where: config.server, close };
  },
};

/**
 * @param {{ adapter: string, leases?: object }} config as `readConfig` returns it
 * @param {{ env: Record<string, string | undefined>, clock: import('./system-clock.mjs').Clock, running: string, timeout?: number, signal?: AbortSignal, finishingStop?: AbortSignal }} context the process's
 *   environment, the clock everything the board does reads the time and waits on, the file of the
 *   command that is running, whose folder holds the `board` entry a local board starts its forwarder
 *   from, and the command's time limit in milliseconds from now, where it has one: the deadline,
 *   held in the board's timing, by which either board ends every wait it makes for the command, as
 *   the shared submission and the local board's asks for a forwarder read it there; and the signal that
 *   stops the command, where it takes one, which the board's timing holds too, as `signal` or `finishingStop` (`Timing`)
 * @returns {{ port: import('./adapter.mjs').BoardPort, forward?: Function, keep?: Function, installation?: object, where: string, view?: string,
 *   close: (how?: { gaveUp?: boolean }) => Promise<void>, wakeInterval: number, timing: import('./timing.mjs').Timing, deadline: number }}
 *   the configured board, with what lets go of it as its command ends, `gaveUp` where the command gave up on it before
 *   it answered, its wake interval, its timing (the clock and the length of each
 *   lease) and the command's deadline on that clock, `Infinity` where it has none
 */
export function openBoard(config, { env, clock, running, timeout, signal, finishingStop }) {
  const timing = timingOf(config.leases, clock, { deadline: timeout === undefined ? Infinity : clock.now() + timeout, signal, finishingStop });
  return { ...ADAPTERS[config.adapter](config, { env, running, timing }), wakeInterval: config.wakeInterval, timing, deadline: timing.deadline };
}
