import { headers } from '@nats-io/nats-core';
import { parseRequest, serialiseRequest } from '../forwarder/requests.mjs';
import { wroteNothing } from '../forwarder/submission.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { asRefusal } from './board-client.mjs';
import { hasForwarder } from './forwarding.mjs';
import { REQUEST_NAME_HEADER, REQUESTS, SLOTS, STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * The member's slots and the board's records, as the door `submission.mjs` submits a request
 * through: a request goes to the first of the member's slots that holds none, and the forwarder
 * removes it once the board holds its outcome; `held` gets what settles it. Each step is made on the
 * connection as it is then, made again where it closed, settles `no-board` once that connection
 * closes, and reports every failure of the server's as a board refusal, as the submission reads
 * them. A write whose connection cannot be opened has written nothing, so it is marked `wroteNothing`,
 * as `asRefusal` marks a request the server refused for the credential's permissions.
 *
 * @param {{ open: () => Promise<object> }} connection
 * @param {import('../system-clock.mjs').Clock} clock
 * @param {{ held: (client: object) => Promise<unknown>, posted?: (client: object) => Promise<unknown> }} looks
 *   what the board holds for the request, and for a post its id wherever the sender may read it
 */
export function requestsOf(connection, clock, { held, posted }) {
  const step = (work) => async (...args) => {
    try {
      const client = await connection.open();
      return await client.whileOpen(work(client, ...args));
    } catch (error) {
      throw asRefusal(error);
    }
  };
  return {
    held: step(async (client) => (await held(client)) ?? undefined),
    ...(posted === undefined ? {} : { posted: step(async (client) => (await posted(client)) ?? undefined) }),
    refusal: step(async (client, name) => {
      const refused = await client.get(STREAM, SUBJECTS.refused(client.member, name));
      if (refused === null) return undefined;
      const { code, why } = refused.json();
      return new BoardRefusal(code, why);
    }),
    forwarderLive: step((client) => hasForwarder(client, clock.now())),
    write: async (name, request) => {
      let client;
      try {
        client = await connection.open();
      } catch (error) {
        throw wroteNothing(asRefusal(error));
      }
      try {
        const existing = await client.whileOpen(queuedUnder(client, name));
        if (existing === undefined) await client.whileOpen(send(client, name, serialiseRequest(request)));
        return { remove: async () => {}, existing };
      } catch (error) {
        throw asRefusal(error);
      }
    },
  };
}

/**
 * What the request already queued under `name` in the member's own slots asks for, as a post of the
 * member's, as the local board's outbox gives it back; undefined where none is queued under the
 * name, or the one queued asks for no post. The member's credential reads its own slots and no one's
 * else.
 */
async function queuedUnder(client, name) {
  const slots = await Promise.all(Array.from({ length: SLOTS }, (_, slot) => client.get(REQUESTS, SUBJECTS.request(client.member, slot))));
  const queued = slots.find((message) => message !== null && message.header.get(REQUEST_NAME_HEADER) === name);
  if (queued === undefined) return undefined;
  try {
    const { to, text, replyTo } = parseRequest(queued.string());
    return { from: client.member, to, text, replyTo };
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/**
 * Sends a request to the first of the member's slots that holds none.
 *
 * @throws {BoardRefusal} `outbox-full`, marked `wroteNothing`, where every slot holds a request
 */
async function send(client, name, text) {
  const start = Math.floor(Math.random() * SLOTS);
  for (let offset = 0; offset < SLOTS; offset += 1) {
    const sent = await client.writeOnce(SUBJECTS.request(client.member, (start + offset) % SLOTS), text, { headers: headed(name) });
    if (sent !== undefined) return;
  }
  throw wroteNothing(new BoardRefusal('outbox-full', `${client.member} has ${SLOTS} requests waiting for the forwarder, the most it may; wait for the forwarder to take them`));
}

function headed(name) {
  const named = headers();
  named.set(REQUEST_NAME_HEADER, name);
  return named;
}
