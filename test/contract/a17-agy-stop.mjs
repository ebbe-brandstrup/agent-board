import { describe, test, beforeEach, afterEach, eventually } from '../watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from './members.mjs';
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
      const afterWake = (await stopsOf(session))[2];
      assert.deepEqual([afterWake.fields.continuationActive, afterWake.fields.fullyIdle, JSON.parse(afterWake.stdout).decision], [false, false, 'continue']);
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
      assert.equal((await sentBack(first)).length, 2);
      assert.equal((await sentBack(second)).length, 0);
    });

    test('the second Stop in one turn, the agent having failed to start the receiver, sends nothing, and the next turn sends the instruction again', async () => {
      const session = sessions().agy(critic, { declines: true });
      await session.event('turn-ended');
      const [asked, again] = await stopsOf(session);
      assert.deepEqual([asked.fields.continuationActive, JSON.parse(asked.stdout).decision], [false, 'continue']);
      assert.deepEqual([again.fields.continuationActive, again.stdout], [true, '{}']);
      assert.equal((await sentBack(session)).length, 1);
      await session.type();
      await session.event('turn-ended', 1);
      const stops = await stopsOf(session);
      assert.deepEqual([stops.length, JSON.parse(stops[2].stdout).decision, stops[3].stdout], [4, 'continue', '{}']);
      assert.equal((await sentBack(session)).length, 2);
    });

    test('a hook in a subagent\'s conversation answers its nothing, so only the session itself is sent back', async () => {
      const session = sessions().agy(critic, { subagent: true });
      await session.event('turn-ended');
      const events = await session.events();
      const answered = (name) => events.filter((event) => event.event === name).map(({ stdout }) => stdout);
      assert.deepEqual([answered('subagent-PostInvocation'), answered('subagent-Stop'), answered('subagent-PreToolUse')], [['{}', '{}', '{}'], ['{}', '{}'], ['']]);
      assert.equal((await sentBack(session)).length, 1);
    });
  });
}
