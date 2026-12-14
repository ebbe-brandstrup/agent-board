import { newLocalBoard } from './local/board-factory.mjs';
import { newNatsBoard } from './nats/board-factory.mjs';
import { natsServerPerFile } from './nats/server.mjs';

/**
 * The boards a flow runs on: a local board in a folder of its own, and a NATS board in an account
 * of its own on the file's one `nats-server`, started at the first NATS board the file opens. Each
 * opener takes the options of its board's factory (`leases`, `wakeInterval`) and resolves to that
 * factory's board, with no grants and no forwarder. Call it at the top level of a flow file, where
 * the server's `after` belongs to the file.
 *
 * @returns {{ local: (options?: object) => Promise<object>, NATS: (options?: object) => Promise<object> }}
 */
export function flowBoards() {
  const natsServer = natsServerPerFile();
  return {
    local: (options) => newLocalBoard(options),
    NATS: async (options) => newNatsBoard({ ...options, account: await natsServer.account() }),
  };
}
