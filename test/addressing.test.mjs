import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { refuseUnlessMayAddress } from '../src/addressing.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const [outsider, critic] = ['run/outsider', 'run/critic'].map((id) => MemberId.parse(id));
const refusedWith = (code, why) => (error) => error instanceof BoardRefusal && error.code === code && error.message === why;

test('a post the board lets its sender address to its recipient is not refused', () => {
  assert.doesNotThrow(() => refuseUnlessMayAddress(outsider, critic, true));
});

test('a post the board does not let its sender address to its recipient is refused not-granted, saying who may not post to whom', () => {
  assert.throws(() => refuseUnlessMayAddress(outsider, critic, false), refusedWith('not-granted', 'run/outsider may not post to run/critic'));
});
