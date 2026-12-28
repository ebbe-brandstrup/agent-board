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
 * - `whileOpen(work)` runs `work` on the connection, and rejects as `open()` does where the connection
 *   cannot be made, and as the connection's own `whileOpen` does where the work fails or the
 *   connection closes first.
 * - `close()` closes the connection, waiting for one still being made.
 *
 * With `signal`, the stop of the run the connection is for ends every wait for one being made, `close()`'s
 * included, with the signal's reason, however long the server leaves the connect unanswered; and none is
 * begun after it, so other work the run still does as it ends is done where a connection is open, and fails
 * with that reason where none is. `lettingGo(work)` is for what the run holds on the board: it does `work` as
 * `whileOpen` does, but over the connection being made, or one made for it, after the stop too, and
 * its caller bounds it (`lettingGoBy`). The client library offers no way to end a connect under way, so it is left to
 * end by its own limit, holding the process unless that exits (`ended` in `process-io.mjs`), and what it makes is closed.
 *
 * @param {() => Promise<{ isClosed: () => boolean, close: () => Promise<void>, whileOpen: (work: Promise<unknown>) => Promise<unknown> }>} connect
 *   refuses `no-board` where the server cannot be reached
 * @param {string} where the board, as a refusal names it
 * @param {{ signal?: AbortSignal }} [run]
 */
export function reconnecting(connect, where, { signal } = {}) {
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
      (client) => (current = client),
      (error) => {
        made = undefined;
        throw error;
      },
    );
    return made;
  };
  const open = () => (!closed && !isOpen() && signal?.aborted ? Promise.reject(stopOfTheRun(signal.reason)) : unlessStopped(connected, signal));
  return {
    open,
    whileOpen: async (work) => {
      const client = await open();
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
      if (isStillBeingMade && signal?.aborted) closing?.catch(() => {});
      else await closing;
    },
  };
}
