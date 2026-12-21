import { RequestError } from '@nats-io/nats-core';
import { BoardRefusal } from '../refusal.mjs';
import { parsedJson, shaped } from '../shape.mjs';
import { lastEntryOf, writtenOnRevision } from './key-revisions.mjs';
import { BUCKETS } from './layout.mjs';
import { textOf } from './stored-messages.mjs';
import { SUBJECTS } from './subjects.mjs';

const HOLDER = { server: 'text', client: 'positive-integer' };
const REFUSAL = { code: 'bad-record', what: 'the turn to revoke' };

/** How long a run waits before it looks again whether the one before it has ended, in milliseconds. */
const LOOK_MS = 50;

/**
 * A client id no connection has: a server numbers its connections from 1, one by one. Not 0, which the
 * server reads as no id at all, and answers with every connection it holds.
 */
const NO_CLIENT = Number.MAX_SAFE_INTEGER;

/**
 * Takes the turn to change the account's JWT, so one revocation at a time reads it and writes it
 * back: the server takes a JWT whole and offers no write conditional on the one it replaces.
 *
 * A turn is an open connection. The installation's record names the system connection of the run
 * whose turn it is, and the next run takes the turn, by a write conditional on that record, only
 * once the server says the connection is closed. So a run ends its turn by ending, however it ends,
 * and one that ended can write nothing more. A run that keeps its turn for longer than `lease`, as a
 * paused one does, has its connection closed by the next one, and finds it closed if it goes on.
 *
 * The caller holds the turn once this resolves, until `nc` closes, and writes the account's JWT on
 * `nc` alone. Before it takes the turn, and so writes anything, it asks the server for all that the
 * wait for another run may need, so a user that may not ask it is refused at its first run and not
 * only once it meets a run that stopped.
 *
 * @param {object} client the installation's own client, which reads and writes the turn's key
 * @param {object} nc the run's connection as a system account's user, which may ask `$SYS.REQ.SERVER.>`
 * @param {{ clock: import('../system-clock.mjs').Clock, lease: number }} timing the clock waited on,
 *   and the milliseconds another run may keep its turn once this has found it under way
 * @returns {Promise<void>}
 */
export async function turnTaken(client, nc, timing) {
  await askedForNothing(nc);
  const read = () => heldTurn(client);
  const text = JSON.stringify({ server: nc.info.server_id, client: nc.info.client_id });
  for (;;) {
    const turn = await read();
    if (turn.holder !== undefined) await connectionClosed(nc, turn.holder, timing);
    if (await writtenOnRevision(client, { bucket: BUCKETS.issued, key: SUBJECTS.revoking, revision: turn.revision, text }, read)) return;
  }
}

/** Makes each request a wait for another run makes, of a connection no client has, so it changes nothing. */
async function askedForNothing(nc) {
  for (const request of ['CONNZ', 'KICK']) await askedOfServer(nc, { server: nc.info.server_id, client: NO_CLIENT }, request);
}

/** Resolves once the holder's connection is closed, closing it where it is still open after `lease`. */
async function connectionClosed(nc, holder, { clock, lease }) {
  const kept = lasting(clock, lease);
  try {
    while (!(await isClosed(nc, holder))) {
      if (kept.isOver()) await askedOfServer(nc, holder, 'KICK');
      else await clock.sleep(LOOK_MS);
    }
  } finally {
    kept.stop();
  }
}

/** A time of `ms` that begins now, one sleep long, so it is the time that passes whatever is done meanwhile. `stop()` leaves no timer. */
function lasting(clock, ms) {
  const stopped = new AbortController();
  let over = false;
  clock.sleep(ms, { signal: stopped.signal }).then(() => { over = true; }, () => {});
  return { isOver: () => over, stop: () => stopped.abort() };
}

/** @returns {Promise<{ text: string | undefined, revision: number, holder: { server: string, client: number } | undefined }>} whose turn it is or last was */
async function heldTurn(client) {
  const entry = await lastEntryOf(client, { bucket: BUCKETS.issued, key: SUBJECTS.revoking });
  if (entry === undefined) return { text: undefined, revision: 0, holder: undefined };
  const text = textOf(entry);
  return { text, revision: entry.seq, holder: holderOf(text) };
}

/** @returns {{ server: string, client: number } | undefined} undefined for a text no run wrote, or none that can be read, which holds no turn */
function holderOf(text) {
  if (text === undefined) return undefined;
  try {
    return shaped(parsedJson(text, REFUSAL), HOLDER, REFUSAL);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/** Whether the holder's connection is closed: its server lists it no more, or no server of that id answers, as once it was started again. */
async function isClosed(nc, holder) {
  const answer = await askedOfServer(nc, holder, 'CONNZ');
  return answer === undefined || answer.data?.connections?.length === 0;
}

/** @returns {Promise<object | undefined>} what the holder's server answers `request` of its connection, undefined where no such server runs */
async function askedOfServer(nc, { server, client }, request) {
  try {
    return (await nc.request(`$SYS.REQ.SERVER.${server}.${request}`, JSON.stringify({ cid: client }))).json();
  } catch (error) {
    if (error instanceof RequestError && error.isNoResponders()) return undefined;
    throw error;
  }
}
