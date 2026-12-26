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

test("A57 the unread alone are listed by the member's unread entries, and only the messages of those are asked for", async () => {
  const held = [first, second, third].flatMap((address) => [
    [SUBJECTS.post(address), newPost({ ...address, text: 'held', verifiedBy: 'credential', at: AT, threadOf: () => undefined })],
    [SUBJECTS.fact('delivered', address), newFact({ fact: 'delivered', about: address.id, by: builder, at: AT })],
  ]);
  const connection = connectionToUnreadBucket({
    entries: [removed(entryOf(first)), entryOf(second)].map((entry, index) => ({ ...entry, seq: index + 1 })),
    stored: new Map(held.map(([subject, record]) => [subject, serialiseRecord(record)])),
  });
  const client = await clientOver(connection, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, virtualClock()));
  const items = await inbox({ ...client, member: critic, permissions: PERMISSIONS }, critic, { unread: true });
  assert.deepEqual(items.map(({ id }) => id.toString()), [second.id.toString()]);
  assert.deepEqual(connection.made.map(({ filter_subject: filter }) => filter), ['$KV.unread.run/critic.>']);
  const posts = connection.asked.filter((subject) => subject.startsWith('$JS.API.DIRECT.GET.BOARD.board.post.'));
  assert.deepEqual(posts, [`$JS.API.DIRECT.GET.BOARD.${SUBJECTS.post(second)}`]);
});

test("a member whose credential lacks another's inbox is refused not-granted, told how a grant made since is taken up", async () => {
  await assert.rejects(
    inbox({ member: critic, permissions: PERMISSIONS }, builder, { unread: true }),
    (error) => error instanceof BoardRefusal && error.code === 'not-granted' && error.message === `run/critic may not read the inbox of run/builder; ${A_GRANT_TAKES_A_NEW_CREDENTIAL}`,
  );
});
