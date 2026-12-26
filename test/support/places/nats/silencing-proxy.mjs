import { connect, createServer } from 'node:net';
import { once } from 'node:events';

/**
 * A TCP proxy in front of a NATS server that can silence it: from the moment a client asks what
 * `silence` names, everything a client writes still reaches the server, and nothing the server says
 * reaches a client, over connections that stay open. The silence begins with that request and not
 * before, so the client is never left waiting on another one, which it would ask again without end.
 *
 * @param {string} serverUrl the server's `nats://host:port`
 * @returns {Promise<{ url: string, silence: (subject: string) => Promise<void>, close: () => Promise<void> }>}
 *   `silence(subject)` resolves once a client next publishes to a subject beginning so, whose answer
 *   it then waits for
 */
export async function silencingProxy(serverUrl) {
  const target = new URL(serverUrl);
  const sockets = new Set();
  let awaited;
  let silent = false;
  const proxy = createServer((client) => {
    const server = connect(Number(target.port), target.hostname);
    for (const [from, to] of [[client, server], [server, client]]) {
      sockets.add(from);
      from.on('error', () => {});
      from.on('close', () => {
        sockets.delete(from);
        to.destroy();
      });
    }
    client.on('data', (chunk) => {
      if (awaited !== undefined && chunk.toString('latin1').includes(`PUB ${awaited.subject}`)) {
        silent = true;
        awaited.asked();
      }
      server.write(chunk);
    });
    server.on('data', (chunk) => {
      if (!silent) client.write(chunk);
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  return {
    url: `nats://127.0.0.1:${proxy.address().port}`,
    silence: (subject) => new Promise((asked) => { awaited = { subject, asked }; }),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    },
  };
}
