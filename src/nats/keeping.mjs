import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';
import { credentialFrom } from './credential.mjs';
import { keep } from './keeper.mjs';

const ISSUED = { member: 'text', credential: 'text' };

/**
 * The door of a NATS member's keeper, `board keep`: takes the credential `board issue` printed, on
 * standard input, and keeps it for the member's commands until `signal` aborts. Emits
 * `{ keeping: <member>, keeper: <socket> }` once its socket answers, so whoever starts the member's
 * session can name that socket in `BOARD_KEEPER`.
 *
 * @param {{ issuer: string }} config the NATS board's configuration
 * @param {{ input: string, emit: (value: unknown) => void, signal?: AbortSignal }} options
 * @returns {Promise<{ stopped: string }>} the socket, once it is gone
 * @throws {BoardRefusal} `bad-credential` for input that is not a credential of this board's account
 */
export async function runKeeper(config, { input, emit, signal }) {
  const credential = await credentialFrom(issuedCredential(input), { account: config.issuer });
  const keeper = await keep(credential);
  emit({ keeping: credential.member.toString(), keeper: keeper.socket });
  if (signal !== undefined && !signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  await keeper.close();
  return { stopped: keeper.socket };
}

function issuedCredential(input) {
  let plain;
  try {
    plain = JSON.parse(input);
  } catch {
    throw new BoardRefusal('bad-credential', 'a keeper takes on standard input the one JSON value `board issue` prints');
  }
  return shaped(plain, ISSUED, { code: 'bad-credential', what: 'an issued credential' }).credential;
}
