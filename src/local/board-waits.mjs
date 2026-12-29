import { untilSettledOrDeadline } from '../deadline.mjs';
import { boardFolderFormChecked, boardFolderInThisForm } from './folder-opening.mjs';
import { forwarderAskDue, leaseSlice } from '../forwarder/liveness.mjs';
import { ForwarderFailed } from './forwarder-starter.mjs';
import { unlessTheViewsCannotBeRead } from './view-reads.mjs';

/** How long a wait for a message sleeps from one look at the views to the next. */
const POLL_MS = 20;

/**
 * The board's starter as every ask of this board reaches it: each ask is waited for no later than
 * the command's `deadline` (`untilSettledOrDeadline`), and one the deadline cuts off answers that no
 * forwarder could be had by then. The deadline cuts only the wait: the start it asked for goes on while the
 * command runs, the next ask meets what it did, and the command ends once its forwarder is launched (`launched`).
 * The board hands no other starter to anything that asks, so no ask can miss the deadline.
 */
export function byTheDeadline(starter, { clock, deadline }) {
  return { ...starter, ensure: async () => (await untilSettledOrDeadline(starter.ensure(), deadline, clock)) ?? false };
}

/**
 * The board's operations, each waiting first for the board's opening, made once, at its first
 * operation: its folder opened in this build's form (`boardFolderInThisForm`), before anything in it
 * is read or written, and then the one start of a forwarder the board asks of its starter. An opening
 * that fails is not kept: the operation it failed is refused with its error, and the next operation
 * opens the board again, so a fault that passes does not refuse every operation of a process that
 * keeps the board open. A forwarder that failed (`ForwarderFailed`) refuses no operation here: one
 * that waits on a forwarder meets it there, and one that reads the views answers from them.
 *
 * @param {string} root the board folder
 * @param {{ ensure: () => Promise<boolean>, launched: () => Promise<void> }} starter
 * @param {() => number} now the clock a new folder's form is stamped by
 * @param {Record<string, Function>} operations
 * @returns {{ operations: Record<string, Function>, launched: () => Promise<void> }} the operations, and what a
 *   command waits for before its process ends: that an opening under way has asked for its forwarder, and that
 *   no launch of one is under way, so a board found with no forwarder has had one launched, whatever the
 *   command's time limit
 */
export function afterOpening(root, starter, now, { needingForwarder = {}, ownWrites = {}, reads = {} }) {
  let checked;
  let formed;
  let started;
  let startedInvoked = false;
  let asked = Promise.resolve();
  const ensureChecked = () => (checked ??= boardFolderFormChecked(root).catch((error) => {
    checked = undefined;
    throw error;
  }));
  const ensureFormed = () => (formed ??= boardFolderInThisForm(root, now).catch((error) => {
    formed = undefined;
    throw error;
  }));
  const start = async () => {
    startedInvoked = true;
    const asking = Promise.withResolvers();
    asked = asking.promise;
    try {
      await ensureFormed();
      const answer = starter.ensure();
      asking.resolve();
      await answer.catch(unlessTheForwarderFailed);
    } finally {
      asking.resolve();
    }
  };
  const ensureStarted = () => (started ??= start().catch((error) => {
    started = undefined;
    throw error;
  }));
  const wrap = (group, gate) => Object.entries(group).map(([name, operation]) => [name, async (...args) => {
    await gate();
    return operation(...args);
  }]);
  return {
    operations: Object.fromEntries([...wrap(needingForwarder, ensureStarted), ...wrap(ownWrites, ensureFormed), ...wrap(reads, ensureChecked)]),
    launched: async () => {
      if (!startedInvoked) return;
      await asked;
      await starter.launched();
    },
  };
}

/** The end of a wait given `timeout`: its timeout from now, or the command's deadline where that comes first. */
function waitsUntil(timeout, { clock, deadline }) {
  return Math.min(timeout === undefined ? Infinity : clock.now() + timeout, deadline);
}

/**
 * Asks the board's starter for a forwarder where an ask is due (`forwarderAskDue`), once each slice
 * of the forwarder lease across every wait of this board, so a listen or a receiver that waits on a
 * board with no forwarder has one started, as a post's wait does, where its user may start one. The
 * ask is waited for no later than the wait's `deadline` (`untilSettledOrDeadline`), so a wait with a
 * timeout ends at its timeout however long a forwarder takes to serve; its start goes on while the
 * command runs, and the next ask meets what it did. A forwarder that failed (`ForwarderFailed`) does not end the wait:
 * a wait reads the views, which the failure leaves as they were, and the next ask meets the
 * forwarder started once the failure has passed, so a message posted after the record is put right
 * still reaches it.
 */
export function forwarderAskedForEachSlice(starter, { clock, leases }) {
  let askedAt;
  return async (deadline) => {
    if (!forwarderAskDue({ askedAt, now: clock.now(), every: leaseSlice(leases.forwarder) })) return;
    askedAt = clock.now();
    await untilSettledOrDeadline(starter.ensure().catch(unlessTheForwarderFailed), deadline, clock);
  };
}

/** Nothing, for a forwarder that failed; any other failure as it is. */
function unlessTheForwarderFailed(error) {
  if (error instanceof ForwarderFailed) return false;
  throw error;
}

/**
 * @typedef {import('../timing.mjs').Timing & { askForForwarder: (deadline: number) => Promise<void> }} Waiting
 *   what a wait for a message needs: the command's timing, and what asks for a forwarder where an ask
 *   is due (`forwarderAskedForEachSlice`)
 */

/**
 * Waits for what `look` finds in the views, as a listen and a receiver wait for a message. It looks
 * at once, whatever the time, and again after each sleep of `POLL_MS`, asking for a forwarder before
 * the sleep, until a look ends with no time left: `timeout` from now, or the command's deadline
 * where that comes first. A look that meets a view which is lost or damaged has found nothing
 * (`unlessTheViewsCannotBeRead`): the forwarder publishes the view again from the record, so waiting
 * gives the message itself, whole and in its turn. A message the record itself cannot be read for
 * never comes whole, so `look` gives its stand-in and the wait ends with it.
 *
 * @template T
 * @param {() => Promise<T | undefined>} look undefined where it finds nothing
 * @param {number | undefined} timeout milliseconds; undefined for no time limit of the wait's own
 * @param {Waiting} waiting
 * @returns {Promise<T | undefined>} undefined where nothing was found in time
 * @throws what `look` throws for anything but such a view
 */
export async function firstFound(look, timeout, waiting) {
  const { clock } = waiting;
  const deadline = waitsUntil(timeout, waiting);
  for (;;) {
    const found = await unlessTheViewsCannotBeRead(look, undefined);
    if (found !== undefined) return found;
    if (clock.now() >= deadline) return undefined;
    await waiting.askForForwarder(deadline);
    await clock.sleep(Math.max(0, Math.min(POLL_MS, deadline - clock.now())));
  }
}
