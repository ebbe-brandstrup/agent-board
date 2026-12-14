import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MAX_OUTBOX_ENTRIES, MAX_SERVED_OUTBOX_ENTRIES, outboxOf, tidiedAway } from '../src/local/outbox.mjs';
import { requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { recordOf } from './support/values/record-lookup.mjs';

/** An outbox entry as a folder listing gives it: a regular file, or anything else in its place. */
const file = (name) => ({ name, isFile: () => true });
const folder = (name) => ({ name, isFile: () => false });
const requests = (count) => Array.from({ length: count }, (_, index) => file(`${String(index).padStart(5, '0')}.json`));

test("an outbox's requests are its regular .json files whose names do not start with a dot, in order of name", () => {
  const entries = [file('b.json'), file('.a.json.123-abc.tmp'), folder('c.json'), file('notes.txt'), file('a.json'), file('.hidden.json')];
  assert.deepEqual(outboxOf(entries), { names: ['a.json', 'b.json'], overfull: false });
  assert.deepEqual(outboxOf([]), { names: [], overfull: false });
});

test("an outbox holding up to the forwarder's bound of entries is read whole, past the members' bound included, and one holding more is overfull with no names, whatever its entries are", () => {
  assert.ok(MAX_SERVED_OUTBOX_ENTRIES > MAX_OUTBOX_ENTRIES);
  for (const held of [MAX_OUTBOX_ENTRIES + 1, MAX_SERVED_OUTBOX_ENTRIES]) {
    const read = outboxOf([...requests(held - 1), folder('folder.json')]);
    assert.deepEqual([read.names.length, read.overfull], [held - 1, false], `${held} entries`);
  }
  assert.deepEqual(outboxOf(requests(MAX_SERVED_OUTBOX_ENTRIES + 1)), { names: [], overfull: true });
  assert.deepEqual(outboxOf([...requests(MAX_SERVED_OUTBOX_ENTRIES), file('notes.txt')]), { names: [], overfull: true });
});

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const now = '2026-12-08T10:00:00.000Z';
const attempt = BoardId.parse('01JDQ0000000000000000000A1');
/** `count` message ids, in the order their names sort. */
const idsOf = (count) => Array.from({ length: count }, (_, index) => BoardId.parse(`01JDQ00000000000P${String(index).padStart(9, '0')}`));

test("a member's command tidies away the requests in its outbox whose outcome the record holds, a fact or a refusal, and leaves the rest", () => {
  const [delivered, refused, waiting, read] = idsOf(4);
  const message = newPost({ id: read, from: critic, to: builder, text: 'read me', verifiedBy: 'grants-alone', at: now, threadOf: () => undefined });
  const record = recordOf(
    [newPost({ id: delivered, from: builder, to: critic, text: 'held', verifiedBy: 'grants-alone', at: now, threadOf: () => undefined }), newFact({ fact: 'delivered', about: delivered, by: builder, at: now }), message, newFact({ fact: 'read', about: read, by: builder, at: now })],
    [{ owner: builder, name: requestFileName({ message: refused }), refusal: new BoardRefusal('not-granted', 'refused') }],
  );
  const names = [delivered, refused, waiting].map((id) => requestFileName({ message: id }));
  const readName = requestFileName({ message: read, fact: 'read', attempt });
  assert.deepEqual(tidiedAway({ record, owner: builder, names: [...names, readName, 'notes.json'] }), [names[0], names[1], readName]);
});

test("a request is tidied away only for the member whose outcome the record holds: another member's outbox keeps its request of the same name", () => {
  const [id] = idsOf(1);
  const name = requestFileName({ message: id });
  const record = recordOf([], [{ owner: builder, name, refusal: new BoardRefusal('not-granted', 'refused') }]);
  assert.deepEqual([tidiedAway({ record, owner: builder, names: [name] }), tidiedAway({ record, owner: critic, names: [name] })], [[name], []]);
});
