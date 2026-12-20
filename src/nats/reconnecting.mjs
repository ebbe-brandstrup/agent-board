import { BoardRefusal } from '../refusal.mjs';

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
 * @param {() => Promise<{ isClosed: () => boolean, close: () => Promise<void>, whileOpen: (work: Promise<unknown>) => Promise<unknown> }>} connect
 *   refuses `no-board` where the server cannot be reached
 * @param {string} where the board, as a refusal names it
 */
export function reconnecting(connect, where) {
  let made;
  let current;
  let closed = false;
  const open = () => {
    if (closed) return Promise.reject(new BoardRefusal('no-board', `the connection to ${where} was closed by its process`));
    if (current?.isClosed()) [made, current] = [undefined, undefined];
    made ??= connect().then(
      (client) => (current = client),
      (error) => {
        made = undefined;
        throw error;
      },
    );
    return made;
  };
  return {
    open,
    whileOpen: async (work) => {
      const client = await open();
      return client.whileOpen(work(client));
    },
    close: async () => {
      closed = true;
      const client = await made?.catch(() => undefined);
      await client?.close();
    },
  };
}
