import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { frameShown } from './support/values/frames.mjs';

const POSTED = { id: '01JDQ0000000000000000R0001', thread: '01JDQ0000000000000000R0002' };

test('a frame written for a way of verifying a sender the board has none of is refused, naming it', () => {
  assert.throws(() => frameShown(POSTED, { from: 'run/builder', text: 'hi', verifiedBy: 'os_user' }), /"os_user" is not a way the board verifies a sender/);
});
