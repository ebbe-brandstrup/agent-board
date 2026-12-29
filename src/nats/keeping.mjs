import { isUnderstood } from '../answer-version.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';
import { credentialFrom } from './credential.mjs';
import { keep } from './keeper.mjs';

const ISSUED = { member: 'text', credential: 'text' };
const REFUSAL = { code: 'bad-credential', what: 'an issued credential' };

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

/**
 * Reads the credential in what `board issue` printed, as any program reads an answer of `board`: by its version, with any
 * field it does not know ignored.
 *
 * @param {string} input
 * @returns {string} the credential, not yet read
 * @throws {BoardRefusal} `bad-credential` for text that is not JSON, an answer of another version or of none, a refusal of
 *   `board issue`, whose `why` it gives, and an answer that carries no member or no credential
 */
export function issuedCredential(input) {
  const answer = answerIn(input);
  if (!isUnderstood(answer)) throw new BoardRefusal(REFUSAL.code, 'this is not an answer of `board issue` that this build reads: issue the credential again with `board issue`');
  const { member, credential, refused, why } = answer;
  if (refused !== undefined) throw new BoardRefusal(REFUSAL.code, `\`board issue\` refused: ${why}`);
  return shaped({ member, credential }, ISSUED, REFUSAL).credential;
}

function answerIn(input) {
  try {
    return JSON.parse(input);
  } catch {
    throw new BoardRefusal(REFUSAL.code, 'a keeper takes on standard input the one JSON value `board issue` prints');
  }
}
