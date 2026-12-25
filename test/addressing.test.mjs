import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { refuseUnlessTaken } from '../src/addressing.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const [outsider, critic, lead] = ['run/outsider', 'run/critic', 'run/lead'].map((id) => MemberId.parse(id));
const refusedWith = (code, why) => (error) => error instanceof BoardRefusal && error.code === code && error.message === why;

/** Judges a new post from the outsider to the critic, whom it may address and who is retired to the lead, but for what is given. */
const judged = (given) => () => refuseUnlessTaken({ from: outsider, to: critic, mayAddress: true, successor: lead, isHeld: false, ...given });

test('a post its sender may address to a member that is not retired is not refused', () => {
  assert.doesNotThrow(judged({ successor: undefined }));
});

test('A51 a post its sender may not address to its recipient is refused not-granted, saying that alone, whether or not the recipient is retired or the post held', () => {
  for (const given of [{ successor: undefined }, {}, { isHeld: true }]) {
    assert.throws(judged({ mayAddress: false, ...given }), refusedWith('not-granted', 'run/outsider may not post to run/critic'));
  }
});

test('A51 a post to a retired member is refused retired, in words that name its successor and are true with the successor as their reader', () => {
  assert.throws(
    judged({}),
    refusedWith('retired', 'run/critic is retired and takes no posts; run/lead takes the place of run/critic: any other member writes to run/lead instead, which takes a grant to address it'),
  );
});

test('A51 a post the board holds is not refused for its recipient\'s retirement', () => {
  assert.doesNotThrow(judged({ isHeld: true }));
});
