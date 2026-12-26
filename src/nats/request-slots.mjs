import { headers } from '@nats-io/nats-core';
import { parseRequest, parseRequestFileName, serialiseRequest } from '../forwarder/requests.mjs';
import { givenPost } from '../forwarder/same-post.mjs';
import { wroteNothing } from '../forwarder/submission.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { isAnswered } from './failures.mjs';
import { hasForwarder } from './forwarding.mjs';
import { REQUEST_NAME_HEADER, REQUESTS, SLOTS } from './layout.mjs';
import { refusalOf } from './record.mjs';
import { headerOf } from './stored-messages.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * The member's slots and the board's records, as the door `submission.mjs` submits a request
 * through: a request goes to the first of the member's slots that holds none, and the forwarder
 * removes it once the board holds its outcome; `held` gets what settles it. Each step is made on the
 * connection as it is then, made again where it closed, settles `no-board` once that connection
 * closes, and reports every failure of the server's as a board refusal, as the submission reads
 * them. Only the write knows what it asked before it failed, so it alone marks a refusal
 * `wroteNothing`: where its connection could not be opened, and where the server answered it with a
 * refusal, or it found every slot taken, with no earlier ask of it left unanswered, which may have
 * landed. A connection that failed under it, its credential refused included, leaves it unknown.
 *
 * @param {{ open: () => Promise<object> }} connection
 * @param {import('../system-clock.mjs').Clock} clock
 * @param {{ held: (client: object) => Promise<unknown>, posted?: (client: object) => Promise<unknown> }} looks
 *   what the board holds for the request, and for a post its id wherever the sender may read it
 */
export function requestsOf(connection, clock, { held, posted }) {
  const step = (work) => async (...args) => {
    const client = await connection.open();
    return client.whileOpen(work(client, ...args));
  };
  return {
    held: step(async (client) => (await held(client)) ?? undefined),
    ...(posted === undefined ? {} : { posted: step(async (client) => (await posted(client)) ?? undefined) }),
    refusal: step((client, name) => refusalOf(client, client.member, name)),
    hasForwarder: step((client) => hasForwarder(client, clock.now())),
    write: async (name, request) => {
      let client;
      try {
        client = await connection.open();
      } catch (error) {
        throw wroteNothing(error);
      }
      let mayBeWritten = false;
      try {
        const existing = await client.whileOpen(queuedUnder(client, name));
        if (existing === undefined) await client.whileOpen(send(client, name, serialiseRequest(request), () => { mayBeWritten = true; }));
        return { remove: async () => {}, existing };
      } catch (error) {
        throw (isAnswered(error) || isOutboxFull(error)) && !mayBeWritten ? wroteNothing(error) : error;
      }
    },
  };
}

/**
 * What the request already queued under `name` in the member's own slots asks for, as a post of the
 * member's, as the local board's outbox gives it back; undefined where none is queued under the name, as
 * none is by a message whose headers cannot be read, or the one queued asks for no post. The member's
 * credential reads its own slots and no one's else.
 */
async function queuedUnder(client, name) {
  const slots = await Promise.all(Array.from({ length: SLOTS }, (_, slot) => client.get(REQUESTS, SUBJECTS.request(client.member, slot))));
  const queued = slots.find((message) => message !== null && headerOf(message, REQUEST_NAME_HEADER) === name);
  if (queued === undefined) return undefined;
  try {
    return givenPost(parseRequestFileName(name).message, client.member, parseRequest(queued.string()));
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/**
 * Sends a request to the first of the member's slots that holds none, calling `unanswered()` for each
 * ask the server leaves unanswered in time, whose slot may hold the request from then on.
 *
 * @throws {BoardRefusal} `outbox-full` where every slot holds a request
 */
async function send(client, name, text, unanswered) {
  const start = Math.floor(Math.random() * SLOTS);
  for (let offset = 0; offset < SLOTS; offset += 1) {
    const sent = await client.writeOnce(SUBJECTS.request(client.member, (start + offset) % SLOTS), text, { headers: headed(name) }, unanswered);
    if (sent !== undefined) return;
  }
  throw new BoardRefusal('outbox-full', `${client.member} has ${SLOTS} requests waiting for the forwarder, the most it may; wait for the forwarder to take them`);
}

function isOutboxFull(error) {
  return error instanceof BoardRefusal && error.code === 'outbox-full';
}

function headed(name) {
  const named = headers();
  named.set(REQUEST_NAME_HEADER, name);
  return named;
}
