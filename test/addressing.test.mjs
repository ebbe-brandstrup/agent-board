import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { refuseUnlessMayAddress, refuseUnlessTaken, refuseWhereRetired } from '../src/addressing.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const [outsider, critic, lead] = ['run/outsider', 'run/critic', 'run/lead'].map((id) => MemberId.parse(id));
const refusedWith = (code, why) => (error) => error instanceof BoardRefusal && error.code === code && error.message === why;

test('a post the board lets its sender address to its recipient is not refused', () => {
  assert.doesNotThrow(() => refuseUnlessMayAddress(outsider, critic, true));
});

test('a post the board does not let its sender address to its recipient is refused not-granted, saying who may not post to whom', () => {
  assert.throws(() => refuseUnlessMayAddress(outsider, critic, false), refusedWith('not-granted', 'run/outsider may not post to run/critic'));
});

test('a post to a member that is not retired is not refused', () => {
  assert.doesNotThrow(() => refuseWhereRetired(critic, undefined));
});

test('A51 a post to a retired member is refused retired, in words that name its successor and are true with the successor as their reader', () => {
  assert.throws(
    () => refuseWhereRetired(critic, lead),
    refusedWith('retired', 'run/critic is retired and takes no posts; run/lead takes the place of run/critic: any other member writes to run/lead instead, which takes a grant to address it'),
  );
});

test('A51 a post is refused for its recipient\'s retirement only where its sender may address the member and the board does not hold it', () => {
  const refusedFor = (given) => {
    try {
      refuseUnlessTaken({ from: outsider, to: critic, mayAddress: true, successor: lead, isHeld: false, ...given });
      return undefined;
    } catch ({ code, message }) {
      return [code, message.includes('run/lead')];
    }
  };
  assert.deepEqual([{}, { isHeld: true }, { successor: undefined }].map(refusedFor), [['retired', true], undefined, undefined]);
  assert.deepEqual([{ mayAddress: false }, { mayAddress: false, isHeld: true }].map(refusedFor), [['not-granted', false], ['not-granted', false]]);
});
