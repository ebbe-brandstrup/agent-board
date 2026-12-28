import { once } from 'node:events';
import { connect, createServer } from 'node:net';

/** A client's line that publishes, and the subject it publishes to. */
const PUBLISHED = /^H?PUB (\S+)/;

/**
 * An address on this machine that a NATS server's clients reach it at however often the server is
 * started again, each time on a port of its own. The test's process listens at it until `close()`, so
 * no other program can be given its port while the server is down. Until it leads somewhere, a connection to
 * it is reset, as nobody serves there.
 *
 * - `url`: the address.
 * - `leadTo(serverUrl)`: connections made from then on reach the server there.
 * - `leadNowhere()`: connections made from then on are reset.
 * - `published()`: the subjects its clients have published to, in order, each as often as they did,
 *   whether or not the server has read them, but for clients whose connection is encrypted.
 * - `close()`: lets the address go, and ends every connection made to it.
 *
 * @returns {Promise<{ url: string, leadTo: (serverUrl: string) => void, leadNowhere: () => void, published: () => string[], close: () => Promise<void> }>}
 */
export async function heldAddress() {
  const sockets = new Set();
  const subjects = [];
  let target;
  const listener = createServer((client) => {
    client.on('error', () => {});
    if (target === undefined) {
      client.resetAndDestroy();
      return;
    }
    const server = connect(Number(target.port), target.hostname);
    let unended = '';
    client.on('data', (chunk) => {
      const lines = (unended + chunk.toString('latin1')).split('\r\n');
      unended = lines.pop();
      subjects.push(...lines.map((line) => PUBLISHED.exec(line)?.[1]).filter((subject) => subject !== undefined));
    });
    for (const [from, to] of [[client, server], [server, client]]) {
      sockets.add(from);
      from.on('error', () => {});
      from.on('close', () => {
        sockets.delete(from);
        to.end();
      });
      from.pipe(to);
    }
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  return {
    url: `nats://127.0.0.1:${listener.address().port}`,
    leadTo: (serverUrl) => { target = new URL(serverUrl); },
    leadNowhere: () => { target = undefined; },
    published: () => [...subjects],
    close: async () => {
      for (const socket of sockets) socket.destroy();
      if (listener.listening) await new Promise((resolve) => listener.close(resolve));
    },
  };
}
