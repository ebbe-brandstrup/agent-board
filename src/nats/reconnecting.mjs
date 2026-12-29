import { untilSettledOrDeadline } from '../deadline.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { unlessStopped } from './asking-again.mjs';
import { stopOfTheRun } from './failures.mjs';

/**
 * A connection to the board kept for a process's operations, made again whenever the one before
 * has closed, so a server restarted, or a network that dropped, costs the operations in between and
 * not the process. Every caller shares the connection made or being made: work begun together while none is
 * open waits for the one connection made for it, rather than each making its own, so `close()`
 * reaches every connection this made. Once `close()` is called, no connection is made again.
 *
 * - `open()` resolves to the open connection, making it where there is none; it rejects as `connect`
 *   does where it cannot be made, and the next `open()` tries again; after `close()`, it rejects
 *   `no-board`.
 * - `whileOpen(work, { reachedBy })` runs `work` on the connection, and rejects as `open()` does where the connection
 *   cannot be made, and as the connection's own `whileOpen` does where the work fails or the
 *   connection closes first.
 * - `close()` closes the connection, waiting for one still being made.
 *
 * With `untilReached`, the time limit and the stop of the command the connection is for end every wait for the
 * first connection, `close()`'s included, and none is begun after them: past `deadline` on `clock` with a refusal
 * `no-board`, since the command never learnt what the board holds, and at the stop with its reason. `reachedBy`
 * gives one piece of work another deadline for that wait. Once the board was reached they end nothing here, as a
 * command past them may have its end to record, for which a connection that was lost is made again; its caller
 * bounds that (`finishingBy`).
 *
 * With `signal`, the stop of the run the connection is for ends every wait for one being made, `close()`'s
 * included, with the signal's reason, however long the server leaves the connect unanswered; and none is
 * begun after it, so other work the run still does as it ends is done where a connection is open, and fails
 * with that reason where none is. `lettingGo(work)` is for what the run holds on the board: it does `work` as
 * `whileOpen` does, but over the connection being made, or one made for it, after the stop too, and
 * its caller bounds it (`patienceOf`). The client library offers no way to end a connect under way, so it is left to
 * end by its own limit, holding the process unless that exits (`ended` in `process-io.mjs`), and what it makes is closed.
 *
 * @param {() => Promise<{ isClosed: () => boolean, close: () => Promise<void>, whileOpen: (work: Promise<unknown>) => Promise<unknown> }>} connect
 *   refuses `no-board` where the server cannot be reached
 * @param {string} where the board, as a refusal names it
 * @param {{ signal?: AbortSignal, untilReached?: { signal?: AbortSignal, deadline: number, clock: import('../system-clock.mjs').Clock } }} [run]
 */
export function reconnecting(connect, where, { signal, untilReached = { deadline: Infinity }, boundReconnects = false } = {}) {
  let wasReached = false;
  let made;
  let current;
  let closed = false;
  const isOpen = () => {
    if (current?.isClosed()) [made, current] = [undefined, undefined];
    return current !== undefined;
  };
  const connected = () => {
    if (closed) return Promise.reject(new BoardRefusal('no-board', `the connection to ${where} was closed by its process`));
    if (isOpen()) return made;
    made ??= connect().then(
      (client) => {
        wasReached = true;
        return (current = client);
      },
      (error) => {
        made = undefined;
        throw error;
      },
    );
    return made;
  };
  const isOver = (deadline) => deadline !== Infinity && untilReached.clock.now() >= deadline;
  /** The connection, waited for as the command that has not reached the board yet waits. */
  const firstReached = async (deadline) => {
    if (untilReached.signal?.aborted) throw stopOfTheRun(untilReached.signal.reason);
    const client = isOver(deadline) ? undefined : await untilSettledOrDeadline(unlessStopped(connected, untilReached.signal), deadline, untilReached.clock);
    if (client === undefined) throw new BoardRefusal('no-board', `the NATS board at ${where} cannot be reached: the command's time limit came before it was`);
    return client;
  };
  const open = async ({ reachedBy = untilReached.deadline } = {}) => {
    if (!closed && !isOpen() && signal?.aborted) throw stopOfTheRun(signal.reason);
    return unlessStopped(closed || isOpen() || (wasReached && !boundReconnects) ? connected : () => firstReached(reachedBy), signal);
  };
  return {
    open,
    whileOpen: async (work, reaching) => {
      const client = await open(reaching);
      return client.whileOpen(work(client));
    },
    lettingGo: async (work) => {
      const client = await connected();
      return client.whileOpen(work(client));
    },
    close: async () => {
      closed = true;
      const closing = made?.then((client) => client.close(), () => {});
      const isStillBeingMade = current === undefined;
      const isGivenUp = signal?.aborted || ((!wasReached || boundReconnects) && (untilReached.signal?.aborted || isOver(untilReached.deadline)));
      if (isStillBeingMade && isGivenUp) closing?.catch(() => {});
      else await closing;
    },
  };
}
