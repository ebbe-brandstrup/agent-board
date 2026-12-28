import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { openNatsBoard } from '../../../../src/nats/adapter.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { timingOf } from '../../../../src/timing.mjs';

/**
 * A TCP proxy in front of a NATS server that resets a client's connection as the client writes to a
 * subject beginning with `prefix`, so the client never hears an answer to it, and may reset the connects
 * that follow.
 *
 * @param {string} serverUrl the server's `nats://host:port`
 * @param {{ prefix: string, limit?: number, resets?: number }} cut `limit` is how many clients it cuts so,
 *   every one by default, and `resets` how many of the connects after the first cut it resets, none by default;
 *   every other client passes through untouched
 * @returns {Promise<{ url: string, cuts: () => number, connectsReset: () => number, close: () => Promise<void> }>}
 */
export async function cuttingProxy(serverUrl, { prefix, limit = Infinity, resets = 0 }) {
  const target = new URL(serverUrl);
  const sockets = new Set();
  let cuts = 0;
  let connectsReset = 0;
  const proxy = createServer((client) => {
    if (cuts > 0 && connectsReset < resets) {
      connectsReset += 1;
      client.on('error', () => {});
      client.resetAndDestroy();
      return;
    }
    const server = connect(Number(target.port), target.hostname);
    let cutting = false;
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    }
    client.on('data', (chunk) => {
      server.write(chunk);
      if (cutting || cuts >= limit || !chunk.toString('latin1').includes(`PUB ${prefix}`)) return;
      cutting = true;
      cuts += 1;
      client.resetAndDestroy();
      server.destroy();
    });
    server.on('data', (chunk) => {
      if (!cutting) client.write(chunk);
    });
    client.on('close', () => server.destroy());
    server.on('close', () => client.destroy());
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  return {
    url: `nats://127.0.0.1:${proxy.address().port}`,
    cuts: () => cuts,
    connectsReset: () => connectsReset,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => (proxy.listening ? proxy.close(resolve) : resolve()));
    },
  };
}

/**
 * A board's port reached through a proxy in front of its server, closed once the case ends.
 *
 * @param {{ url: string }} proxy
 * @param {{ BOARD_CONFIG: string, BOARD_KEEPER: string }} env the environment of the member the port acts as
 */
export async function portThrough(t, proxy, { BOARD_CONFIG, BOARD_KEEPER }) {
  const config = { ...JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), server: proxy.url };
  const opened = openNatsBoard(config, { BOARD_KEEPER }, timingOf(undefined, systemClock));
  t.after(() => opened.close().catch(() => {}));
  return opened.port;
}
