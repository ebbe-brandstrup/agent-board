import { createServer, connect } from 'node:net';
import { once } from 'node:events';

/**
 * A TCP proxy in front of a NATS server that cuts a client off once the client has written to a
 * subject beginning with `prefix`: it passes that write on to the server, holds back everything the
 * server says after it, and closes the client's connection once `afterMs` has passed. So the server
 * has taken the write, and the client never hears that it did.
 *
 * @param {string} serverUrl the server's `nats://host:port`
 * @param {{ prefix: string, afterMs: number, limit?: number, refuseAfter?: number }} cut `limit` is how many clients it cuts,
 *   every one by default; the clients that come after pass through untouched, unless `refuseAfter`
 *   cuts have been made, after which the proxy listens no more and a connect is refused, as by a server out of reach
 * @returns {Promise<{ url: string, cuts: () => number, close: () => Promise<void> }>}
 */
export async function cuttingProxy(serverUrl, { prefix, afterMs, limit = Infinity, refuseAfter = Infinity }) {
  const target = new URL(serverUrl);
  const sockets = new Set();
  let cuts = 0;
  const proxy = createServer((client) => {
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
        client.destroy();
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
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => (proxy.listening ? proxy.close(resolve) : resolve()));
    },
  };
}
