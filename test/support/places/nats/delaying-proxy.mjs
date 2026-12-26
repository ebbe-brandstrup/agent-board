import { connect, createServer } from 'node:net';
import { once } from 'node:events';

/**
 * A TCP proxy in front of a NATS server as a slow link to it: what either side writes reaches the
 * other `eachWayMs` later, in the order it was written, and so does its end, so what it wrote before
 * it closed still arrives. Only `close()` drops what is on its way.
 *
 * @param {string} serverUrl the server's `nats://host:port`
 * @param {number} eachWayMs
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export async function delayingProxy(serverUrl, eachWayMs) {
  const target = new URL(serverUrl);
  const sockets = new Set();
  const proxy = createServer((client) => {
    const server = connect(Number(target.port), target.hostname);
    for (const [from, to] of [[client, server], [server, client]]) {
      sockets.add(from);
      from.on('error', () => {});
      from.on('data', (chunk) => setTimeout(() => { if (!to.destroyed) to.write(chunk); }, eachWayMs));
      from.on('close', () => {
        sockets.delete(from);
        setTimeout(() => to.end(), eachWayMs);
      });
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  return {
    url: `nats://127.0.0.1:${proxy.address().port}`,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    },
  };
}
