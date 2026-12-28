import { credsAuthenticator, wsconnect } from '@nats-io/nats-core';
import { connect } from '@nats-io/transport-node';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { clientOver } from './board-client.mjs';
import { connecting } from './failures.mjs';
import { claimsOf } from './jwt-claims.mjs';
import { askKeeper } from './keeper.mjs';
import { settling } from './settled-requests.mjs';
import { SUBJECTS } from './subjects.mjs';

/** How many of the connection's pings may go unanswered before the connection is taken as gone. */
const PINGS_OUTSTANDING = 2;
/** How many pings a connection sends in the length of its lease, so a lapse is noticed within it. */
const PINGS_PER_LEASE = 3;

/**
 * One connection to the NATS board as the member whose keeper `keeper` names.
 *
 * @param {{ server: string, ca?: string }} config
 * @param {string | undefined} keeper the keeper's socket, from `BOARD_KEEPER`
 * @param {import('../timing.mjs').Timing} timing the clock the client waits on, the connection lease,
 *   and how long a request waits for its answer before it is asked again
 * @param {import('./letting-go.mjs').Patience} [patience] as `clientOver` takes it
 * @returns {Promise<object>} the client, as `openClient` makes it, with `member` and `permissions`
 *   its credential names
 * @throws {BoardRefusal} `no-credential` with no keeper; `no-board` where the server cannot be reached
 */
export async function connectBoard(config, keeper, timing, patience) {
  if (keeper === undefined || keeper === '') throw new BoardRefusal('no-credential', 'the NATS board takes a member\'s credential from its keeper; start one with `board keep` and name its socket in BOARD_KEEPER');
  const claims = claimsOf((await askKeeper(keeper)).jwt);
  const member = MemberId.parse(claims.name);
  const authenticator = async (nonce) => askKeeper(keeper, { nonce });
  const client = await openClient(config, { authenticator, inboxPrefix: SUBJECTS.inboxPrefix(member), views: () => SUBJECTS.views(member) }, timing, { patience });
  return Object.freeze({ ...client, member, permissions: { pub: claims.nats.pub ?? { allow: [] } } });
}

/**
 * One connection to the NATS board as the user whose credential is given: one of the installation's
 * own, such as its forwarder, or a member whose credential is only being tried. Answers come under the
 * installation's own inbox prefix, which no member's credential admits, so a client for a member's
 * work is made by `connectBoard`.
 *
 * @param {{ server: string, ca?: string }} config
 * @param {string} credential a credentials file's text
 * @param {import('../timing.mjs').Timing} timing the clock the client waits on, the connection lease,
 *   how long a request waits for its answer before it is asked again, and the signal that stops the
 *   run the connection is for, where it has one
 * @param {{ patience?: import('./letting-go.mjs').Patience, transport?: (options: object) => Promise<object> }} [how] the run's patience, as
 *   `clientOver` takes it, and what makes the connection, as `transportFor` gives it unless the caller makes more of it
 * @returns {Promise<object>} the client, as `openClient` makes it
 * @throws {BoardRefusal} `no-board` where the server cannot be reached; `not-granted` where it refuses the credential;
 *   `bad-credential` for text that is not a credentials file's
 */
export async function connectWith(config, credential, timing, how) {
  return openClient(config, { authenticator: authenticatorOf(credential), inboxPrefix: '_INBOX' }, timing, how);
}

/**
 * What answers a server's nonce with a credential, as a connect takes it.
 *
 * @param {string} credential a credentials file's text
 * @returns {(nonce?: string) => object} which throws `bad-credential` where the text is not a credentials file's
 */
export function authenticatorOf(credential) {
  const answer = credsAuthenticator(new TextEncoder().encode(credential));
  return (nonce) => {
    try {
      return answer(nonce);
    } catch (error) {
      throw new BoardRefusal('bad-credential', `not a credential a server can be reached with: ${error.message}`);
    }
  };
}

/** A connection to the server under the identity its `authenticator` answers for, and the client over it (`clientOver`). */
async function openClient({ server, ca }, { authenticator, inboxPrefix, views }, timing, { patience, transport = transportFor(server) } = {}) {
  const nc = await connecting(server, () => transport({ servers: server, authenticator, inboxPrefix, ...connectionLimits(timing.leases.connection), reconnect: false, ...tlsFor(server, ca) }));
  return clientOver(nc, { server, inboxPrefix, views }, timing, patience);
}

/**
 * What a connection's lease asks of its client: the connect takes the lease, and a server that
 * answers none of the pings sent over the lease is taken as gone.
 *
 * @param {number} lease the connection lease, in milliseconds
 */
export function connectionLimits(lease) {
  return { timeout: lease, pingInterval: Math.ceil(lease / PINGS_PER_LEASE), maxPingOut: PINGS_OUTSTANDING };
}

/**
 * The TLS options for `server`: a `tls://` server is reached with TLS required, so a server, or one
 * in its place, that offers none is refused rather than spoken to in the clear; with `ca`, its
 * certificate is checked against that authority. Other schemes carry their own: `wss://` is TLS by
 * its URL, and `nats://` and `ws://` are taken only on this machine (`config.mjs`).
 */
function tlsFor(server, ca) {
  if (!server.startsWith('tls://')) return {};
  return { tls: ca === undefined ? {} : { caFile: ca } };
}

/** @returns {(options: object) => Promise<object>} what makes a connection to `server`, over the protocol its URL names, every request over it settled (`settling`) */
export function transportFor(server) {
  return settling(/^wss?:\/\//.test(server) ? wsconnect : connect);
}
