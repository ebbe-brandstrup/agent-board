import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { parseArmedReceiver, serialiseArmedReceiver } from '../src/local/armed-receiver.mjs';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';

const isBadRecord = (error) => error instanceof BoardRefusal && error.code === 'bad-record';

test("a member's armed-receiver record holds the receiver's id alone, and reads back as that receiver", () => {
  const receiver = BoardId.fresh(systemClock);
  const text = serialiseArmedReceiver(receiver);
  assert.deepEqual(JSON.parse(text), { receiver: receiver.toString() });
  assert.ok(parseArmedReceiver(text).equals(receiver));
});

const withUndeclaredKey = JSON.stringify({ receiver: BoardId.fresh(systemClock).toString(), armedBy: 'run/critic' });

for (const [what, text] of [
  ['{"receiver":"not an id"}', '{"receiver":"not an id"}'],
  ['{}', '{}'],
  ['{"receiver":7}', '{"receiver":7}'],
  ['not JSON', 'not JSON'],
  ['a valid receiver id beside a key the record does not declare', withUndeclaredKey],
]) {
  test(`a member's armed-receiver record that is not one the board wrote is refused as bad-record: ${what}`, () => {
    assert.throws(() => parseArmedReceiver(text), isBadRecord);
  });
}
