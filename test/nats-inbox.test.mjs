import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { headers } from '@nats-io/nats-core';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { A_GRANT_TAKES_A_NEW_CREDENTIAL } from '../src/listing.mjs';
import { MemberId } from '../src/member-id.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { inbox, placesOf } from '../src/nats/inbox.mjs';
import { namedBy } from '../src/nats/messages.mjs';
import { permissionsFor } from '../src/nats/permissions.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { waitingAddressOf } from '../src/nats/unread-entries.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { connectionToUnreadBucket } from './support/values/nats/stub-connection.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const AT = '2026-12-25T10:00:00.000Z';
const PERMISSIONS = permissionsFor(grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }), critic);
const [first, second, third] = [1, 2, 3].map((index) => ({ to: critic, id: BoardId.parse(`01JF${String(index).padStart(22, '0')}`), from: builder }));
const entryOf = (address) => ({ subject: `$KV.unread.${SUBJECTS.address(address)}` });
/** The entry as the server copies it from the post that stands at `place` on the board. */
const copiedFrom = (address, place) => {
  const copied = headers();
  copied.set('Nats-Stream-Source', `BOARD ${place} board.post.> $KV.unread.> ${SUBJECTS.post(address)} PHUzGnC1`);
  return { ...entryOf(address), headers: copied };
};
/** The entry with its key marked removed, as a key-value bucket marks one. */
const removed = (entry) => {
  const marked = headers();
  marked.set('KV-Operation', 'DEL');
  return { ...entry, headers: marked };
};
const listedAs = (places) => places.map(({ address, bytes }) => [address.id.toString(), bytes]);

test('A57 the unread read out are the entries listed, in order, without one whose key was removed or names no message', () => {
  const listed = [{ ...entryOf(first), size: 5 }, { ...removed(entryOf(second)), size: 0 }, { subject: '$KV.unread.names.no.message', size: 6 }, { ...entryOf(third), size: 7 }];
  assert.deepEqual(listedAs(placesOf(listed, waitingAddressOf)), [[first.id.toString(), 5], [third.id.toString(), 7]]);
});

test('A57 the posts read out are those listed, in order, without one whose subject names no message', () => {
  const listed = [{ subject: SUBJECTS.post(first), size: 5 }, { subject: 'board.post.names.no.message', size: 6 }, { subject: SUBJECTS.post(second), size: 7 }];
  assert.deepEqual(listedAs(placesOf(listed, ({ subject }) => namedBy(subject))), [[first.id.toString(), 5], [second.id.toString(), 7]]);
});

/** The records of each message delivered to the critic, and of the read of each of `read`, by their subjects. */
const recordsOf = (addresses, { read = [] } = {}) => new Map([
  ...addresses.flatMap((address) => [
    [SUBJECTS.post(address), newPost({ ...address, text: 'held', verifiedBy: 'credential', at: AT, threadOf: () => undefined })],
    [SUBJECTS.fact('delivered', address), newFact({ fact: 'delivered', about: address.id, by: builder, at: AT })],
  ]),
  ...read.map((address) => [SUBJECTS.fact('read', address), newFact({ fact: 'read', about: address.id, by: critic, at: AT })]),
].map(([subject, record]) => [subject, serialiseRecord(record)]));
/** The ids of the critic's unread messages, as its inbox lists them over `connection`. */
const unreadOver = async (connection) => {
  const client = await clientOver(connection, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, virtualClock()));
  return (await inbox({ ...client, member: critic, permissions: PERMISSIONS }, critic, { unread: true })).map(({ id }) => id.toString());
};
const postsAskedFor = (connection) => connection.asked.filter((subject) => subject.startsWith('$JS.API.DIRECT.GET.BOARD.board.post.'));

test("A57 the unread alone are listed by the member's unread entries, and of the board's posts only those after the last one copied, and only the messages of those are asked for", async () => {
  const connection = connectionToUnreadBucket({
    entries: [removed(entryOf(first)), copiedFrom(second, 8)].map((entry, index) => ({ ...entry, seq: index + 1 })),
    posted: [{ subject: SUBJECTS.post(first), seq: 5 }, { subject: SUBJECTS.post(second), seq: 8 }],
    stored: recordsOf([first, second]),
  });
  assert.deepEqual(await unreadOver(connection), [second.id.toString()]);
  assert.deepEqual(connection.made.map(({ filter_subject: filter, opt_start_seq: from, headers_only: withoutText }) => [filter, from, withoutText]), [['$KV.unread.run/critic.>', undefined, true], [SUBJECTS.postsTo(critic), 9, true]]);
  assert.deepEqual(postsAskedFor(connection), [`$JS.API.DIRECT.GET.BOARD.${SUBJECTS.post(second)}`]);
});

test('A57 a delivered message the server has not copied among the unread entries yet is listed as unread, after those it has, unless it is read already', async () => {
  const posted = [first, second, third].map((address, index) => ({ subject: SUBJECTS.post(address), seq: 10 + index }));
  const stored = recordsOf([first, second, third], { read: [second] });
  const someCopied = connectionToUnreadBucket({ entries: [{ ...copiedFrom(first, 10), seq: 1 }], posted, stored });
  assert.deepEqual(await unreadOver(someCopied), [first, third].map(({ id }) => id.toString()));
  assert.deepEqual(postsAskedFor(someCopied), [first, third].map((address) => `$JS.API.DIRECT.GET.BOARD.${SUBJECTS.post(address)}`));
  assert.deepEqual(await unreadOver(connectionToUnreadBucket({ entries: [], posted, stored })), [first, third].map(({ id }) => id.toString()));
});

test("a member whose credential lacks another's inbox is refused not-granted, told how a grant made since is taken up", async () => {
  await assert.rejects(
    inbox({ member: critic, permissions: PERMISSIONS }, builder, { unread: true }),
    (error) => error instanceof BoardRefusal && error.code === 'not-granted' && error.message === `run/critic may not read the inbox of run/builder; ${A_GRANT_TAKES_A_NEW_CREDENTIAL}`,
  );
});
