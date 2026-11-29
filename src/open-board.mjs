import { BoardRefusal } from './refusal.mjs';
import { openLocalBoard } from './local/adapter.mjs';
import { runForwarder } from './local/forwarding.mjs';

/** How each adapter named in a configuration opens: its port, and its forwarder where it has one. */
const ADAPTERS = {
  local: ({ folder }) => ({ port: openLocalBoard(folder), forward: (options) => runForwarder(folder, options) }),
  nats: () => {
    throw new BoardRefusal('not-supported', 'the NATS board is not available in this build');
  },
};

/**
 * @param {{ adapter: string }} config as `readConfig` returns it
 * @returns {{ port: import('./adapter.mjs').BoardPort, forward?: Function }} the configured board
 * @throws {BoardRefusal} `not-supported` for an adapter this build does not carry
 */
export function openBoard(config) {
  return ADAPTERS[config.adapter](config);
}
