import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';

/** The most a keeper's answer may take before a member's command gives up on it. */
const ANSWER_MS = 5000;

/**
 * Keeps one member's credential for the member's commands, so none of them ever holds it: the
 * credential stays in this process's memory, and the keeper answers on a Unix socket, in a folder
 * of its own that only its operating-system user may enter, with the credential's public JWT and,
 * where asked, a server's nonce signed with the credential's key. It never gives the key out. The
 * folder, socket and all, is removed when the keeper is closed, or at once where the socket cannot
 * be made, so nothing outlives it for a later reader to find.
 *
 * A request is one line of JSON, `{ "nonce"?: <text> }`; the answer is one line, `{ "jwt", "nkey",
 * "sig"? }`, the signature in base64url, or `{ "refused", "why" }` for a request it cannot read.
 *
 * @param {{ jwt: string, user: import('@nats-io/nkeys').KeyPair }} credential as `credentialFrom` reads it
 * @returns {Promise<{ socket: string, close: () => Promise<void> }>}
 */
export async function keep(credential) {
  const folder = await mkdtemp(path.join(tmpdir(), 'board-keeper-'));
  const socket = path.join(folder, 'keeper.sock');
  const server = createServer({ allowHalfOpen: true }, (connection) => answerOn(connection, credential));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  return {
    socket,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(folder, { recursive: true, force: true });
    },
  };
}

function answerOn(connection, { jwt, user }) {
  let text = '';
  connection.setEncoding('utf8');
  connection.on('data', (chunk) => {
    text += chunk;
    if (!text.includes('\n')) return;
    connection.end(`${JSON.stringify(answerTo(text.slice(0, text.indexOf('\n')), { jwt, user }))}\n`);
  });
  connection.on('error', () => {});
}

function answerTo(line, { jwt, user }) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return { refused: 'bad-invocation', why: 'a request to a keeper is one line of JSON' };
  }
  const answer = { jwt, nkey: user.getPublicKey() };
  if (typeof request?.nonce !== 'string') return answer;
  return { ...answer, sig: Buffer.from(user.sign(new TextEncoder().encode(request.nonce))).toString('base64url') };
}

/**
 * Asks the keeper at `socket` for its credential's JWT, and the nonce signed where one is given.
 *
 * @param {string} socket the keeper's socket, as `BOARD_KEEPER` names it
 * @param {{ nonce?: string }} request
 * @returns {Promise<{ jwt: string, nkey: string, sig?: string }>}
 * @throws {BoardRefusal} `no-credential` where no keeper answers there in time
 */
export async function askKeeper(socket, request = {}) {
  try {
    return await new Promise((resolve, reject) => {
      const connection = createConnection(socket);
      let text = '';
      connection.setEncoding('utf8');
      connection.setTimeout(ANSWER_MS, () => connection.destroy(new Error(`no answer within ${ANSWER_MS} ms`)));
      connection.on('connect', () => connection.write(`${JSON.stringify(request)}\n`));
      connection.on('data', (chunk) => { text += chunk; });
      connection.on('end', () => {
        try {
          const answer = JSON.parse(text);
          if (answer.refused !== undefined) reject(new Error(answer.why));
          else resolve(answer);
        } catch (error) {
          reject(error);
        }
      });
      connection.on('error', reject);
    });
  } catch (error) {
    throw new BoardRefusal('no-credential', `no keeper answers at ${socket}: ${error.message}; start one with \`board keep\` and name its socket in BOARD_KEEPER`);
  }
}
