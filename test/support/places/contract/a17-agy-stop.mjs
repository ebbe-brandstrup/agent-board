import { describe, test, beforeEach, afterEach, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { sessionsForEachTest } from './sessions.mjs';

const { builder, critic } = MEMBERS;

/** A17: an agy session is sent back to start a receiver exactly where none runs, as the stand-in agy session shows. */
export function a17AgyStop(newBoard) {
  describe('A17 an agy session is sent back to start a receiver exactly where none runs', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const present = async () => (await board().run(['present', critic])).value.present;
    const stopsOf = async (session) => (await session.events()).filter(({ event }) => event === 'Stop');
    const sentBack = async (session) => (await session.events()).filter(({ event }) => event === 'sent-back');

    test('after a wake, with another background command running, the next message still wakes the session', async () => {
      const session = sessions().agy(critic, { background: true });
      await session.event('allowed');
      const first = await post('one');
      assert.ok((await session.event('receiver-ended', 0)).stdout.includes(`Message ${first.id} `));
      await session.event('receiver-started', 1);
      const next = await post('two');
      const woken = await session.event('receiver-ended', 1);
      assert.deepEqual([woken.status, woken.stdout.includes(`Message ${next.id} `)], [0, true]);
      const events = await session.events();
      const wokenAt = events.findIndex(({ event }) => event === 'receiver-ended');
      const afterWake = events.slice(wokenAt).find(({ event }) => event === 'Stop');
      assert.deepEqual([afterWake.fields.fullyIdle, JSON.parse(afterWake.stdout).decision], [false, 'continue']);
    });

    test('two sessions given one member keep one receiver between them, and neither takes it from the other', async () => {
      const first = sessions().agy(critic, { id: 'conversation-a' });
      await first.event('allowed');
      await eventually(signal(), present, (is) => is === true, 'the first session\'s receiver makes the member present');
      const second = sessions().agy(critic, { id: 'conversation-b' });
      await second.event('turn-ended');
      assert.deepEqual([(await stopsOf(second)).map(({ stdout }) => stdout), await sentBack(second)], [['{}'], []]);
      const posted = await post('for the one receiver');
      assert.ok((await first.event('receiver-ended')).stdout.includes(`Message ${posted.id} `));
      assert.equal((await second.events()).some(({ event }) => event === 'receiver-started'), false);
      await first.event('receiver-started', 1);
      assert.ok((await sentBack(first)).length >= 2, 'the first session is sent back again once its receiver has handed over');
      assert.equal((await sentBack(second)).length, 0);
    });
  });
}
