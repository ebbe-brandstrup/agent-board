import { createServer, connect } from 'node:net';
import { once } from 'node:events';

/**
 * A TCP proxy in front of a NATS server that hands the client everything the server says `delayMs`
 * late, in the order the server said it. Every answer to a request then takes at least `delayMs`,
 * whatever the machine's speed, so a case can tell work that grows with a count of requests from
 * work that does not.
 *
 * @param {string} serverUrl the server's `nats://host:port`
 * @param {{ delayMs: number }} latency
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export async function latencyProxy(serverUrl, { delayMs }) {
  const target = new URL(serverUrl);
  const sockets = new Set();
  const proxy = createServer((client) => {
    const server = connect(Number(target.port), target.hostname);
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    }
    client.on('data', (chunk) => server.write(chunk));
    server.on('data', (chunk) => setTimeout(() => client.write(chunk), delayMs));
    client.on('close', () => server.destroy());
    server.on('close', () => setTimeout(() => client.destroy(), delayMs));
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
