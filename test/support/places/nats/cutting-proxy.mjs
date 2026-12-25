import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { openNatsBoard } from '../../../../src/nats/adapter.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { timingOf } from '../../../../src/timing.mjs';

/**
 * A TCP proxy in front of a NATS server that cuts a client off once the client has written to a
 * subject beginning with `prefix`: it passes that write on to the server, holds back everything the
 * server says after it, and closes the client's connection once `afterMs` has passed. So the server
 * has taken the write, and the client never hears that it did.
 *
 * @param {string} serverUrl the server's `nats://host:port`
 * @param {{ prefix: string, afterMs: number, limit?: number, refuseAfter?: number, resets?: number }} cut `limit` is how many clients it cuts,
 *   every one by default; the clients that come after pass through untouched, unless `refuseAfter`
 *   cuts have been made, after which the proxy listens no more and a connect is refused, as by a server out of reach
 * @returns {Promise<{ url: string, cuts: () => number, connectsReset: () => number, close: () => Promise<void> }>}
 */
export async function cuttingProxy(serverUrl, { prefix, afterMs, limit = Infinity, refuseAfter = Infinity, resets }) {
  const target = new URL(serverUrl);
  const sockets = new Set();
  let cuts = 0;
  let connectsReset = 0;
  const proxy = createServer((client) => {
    if (cuts > 0 && connectsReset < (resets ?? 0)) {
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
      if (cuts >= refuseAfter) proxy.close();
      setTimeout(() => {
        if (resets === undefined) client.destroy();
        else client.resetAndDestroy();
        server.destroy();
      }, afterMs);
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
 * @param {Record<string, number>} [leases] the board's lengths of time, its defaults where none are given
 */
export async function portThrough(t, proxy, { BOARD_CONFIG, BOARD_KEEPER }, leases) {
  const config = { ...JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), server: proxy.url };
  const opened = openNatsBoard(config, { BOARD_KEEPER }, timingOf(leases, systemClock));
  t.after(() => opened.close().catch(() => {}));
  return opened.port;
}
