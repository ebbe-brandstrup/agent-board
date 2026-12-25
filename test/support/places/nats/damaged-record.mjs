import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { jetstream } from '@nats-io/jetstream';
import { BoardId } from '../../../../src/ids.mjs';
import { SUBJECTS } from '../../../../src/nats/subjects.mjs';
import { newFact, newPost, serialiseRecord } from '../../../../src/records.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { STORED_TEXT } from '../damaged-records-suite.mjs';

/** A message's headers as a program other than the board's may write them, with a name the client library refuses to read. */
export const UNREADABLE_HEADERS = { encode: () => new TextEncoder().encode('NATS/1.0\r\nno name(: at all\r\n\r\n') };

/** Each way the board's stream can hold a message at a post's subject that is no post of the board's: its payload and its headers. */
const DAMAGES = {
  'text that is no record': () => [STORED_TEXT],
  'a record of no kind': () => [JSON.stringify({ [STORED_TEXT]: 1 })],
  "another message's record": (between) => [serialiseRecord(postOf({ ...between, id: BoardId.fresh(systemClock) }))],
  'nothing, under headers nobody can read': () => ['', UNREADABLE_HEADERS],
  'a record, under headers nobody can read': (between) => [serialiseRecord(postOf(between)), UNREADABLE_HEADERS],
  'nothing, under no headers': () => [''],
};
export const damagesOnServer = Object.keys(DAMAGES);

const AT = '2026-12-08T10:00:00.000Z';
const postOf = ({ id, from, to }) => newPost({ id, from, to, text: STORED_TEXT, verifiedBy: 'credential', at: AT, threadOf: () => undefined });

/** Writes a message for each of `damages` that the forwarder never made, its post damaged so: the id it is held under, its delivered fact, and the post. @returns {Promise<BoardId[]>} their ids, in order */
export function placeDamaged(server, damages, { from, to }) {
  return asAdministrator(server, async (js) => {
    const ids = [];
    for (const damage of damages) {
      const address = { from, to, id: BoardId.fresh(systemClock) };
      const [payload, written] = DAMAGES[damage](address);
      await js.publish(SUBJECTS.id(address.id), SUBJECTS.post(address).slice('board.post.'.length));
      await js.publish(SUBJECTS.fact('delivered', address), serialiseRecord(newFact({ fact: 'delivered', about: address.id, by: from, at: AT })));
      await js.publish(SUBJECTS.post(address), payload, { headers: written });
      ids.push(address.id);
    }
    return ids;
  });
}

/** Writes the fact of the message at `address` as text that is no record. */
export function damageFact(server, address, fact) {
  return asAdministrator(server, (js) => js.publish(SUBJECTS.fact(fact, address), STORED_TEXT));
}

/** Does `work` on the server's streams as the account's own user, which may write what no member and no forwarder does. */
export async function asAdministrator({ url, admin }, work) {
  const connection = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  try {
    return await work(jetstream(connection));
  } finally {
    await connection.close();
  }
}
