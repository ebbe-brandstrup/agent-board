import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MAX_OUTBOX_ENTRIES, MAX_SERVED_OUTBOX_ENTRIES, outboxOf } from '../src/local/outbox.mjs';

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
