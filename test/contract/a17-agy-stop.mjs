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
    const fromTheModelShown = (events, text) => {
      const shownAt = events.findIndex(({ event, content }) => event === 'injected' && content.includes(text));
      return shownAt === -1 ? [] : events.slice(shownAt);
    };
    /**
     * The Stop that sent the agent back to start the session's second receiver: the last that sent it
     * back before that receiver started. A Stop's event is written once its hook has finished, so
     * where a Stop falls among the receivers' events does not say what it saw; which Stop sent the
     * agent back does.
     */
    const stopThatStartedTheSecondReceiver = async (session) => {
      const events = await session.events();
      const secondStarted = events.map(({ event }, index) => (event === 'receiver-started' ? index : -1)).filter((index) => index >= 0)[1];
      return events.slice(0, secondStarted).filter((each) => each.event === 'Stop' && each.stdout.includes('"decision":"continue"')).at(-1);
    };
    const stopAfterTheModelShown = async (session, text) => (await eventually(signal(), async () => fromTheModelShown(await session.events(), text), (events) => events.some(({ event }) => event === 'Stop'), 'the session runs Stop after the model is shown the wake')).find(({ event }) => event === 'Stop');

    test('after a wake, with another background command running, the next message still wakes the session', async () => {
      const session = sessions().agy(critic, { background: true });
      await session.event('allowed');
      const first = await post('one');
      assert.ok((await session.event('receiver-ended', 0)).stdout.includes(`Message ${first.id} `), await session.told());
      await session.event('receiver-started', 1);
      const next = await post('two');
      const woken = await session.event('receiver-ended', 1);
      assert.deepEqual([woken.status, woken.stdout.includes(`Message ${next.id} `)], [0, true], `${JSON.stringify(woken)} where ${await session.told()}`);
      const sendingBack = await stopThatStartedTheSecondReceiver(session);
      assert.equal(sendingBack?.fields.fullyIdle, false, `${JSON.stringify(sendingBack)} of ${await session.told()}`);
    });

    test('two sessions given one member keep one receiver between them, and neither takes it from the other', async () => {
      const first = sessions().agy(critic, { id: 'conversation-a' });
      await first.event('allowed');
      await eventually(signal(), present, (is) => is === true, 'the first session\'s receiver makes the member present');
      const second = sessions().agy(critic, { id: 'conversation-b' });
      const told = async () => `first: ${await first.told()} second: ${await second.told()}`;
      await second.event('turn-ended');
      assert.deepEqual([(await stopsOf(second)).map(({ stdout }) => stdout), await sentBack(second)], [['{}'], []], await told());
      const posted = await post('for the one receiver');
      assert.ok((await first.event('receiver-ended')).stdout.includes(`Message ${posted.id} `), await told());
      assert.equal((await second.events()).some(({ event }) => event === 'receiver-started'), false, await told());
      await first.event('receiver-started', 1);
      assert.ok((await sentBack(first)).length >= 2, `the first session is sent back again once its receiver has handed over: ${await told()}`);
      assert.equal((await sentBack(second)).length, 0, await told());
    });

    test('a wake that joins the turn the agent was sent back in has the next receiver started in that turn', async () => {
      const session = sessions().agy(critic, { wakeJoinsTurn: true });
      await session.event('allowed');
      const posted = await post('lands in the same turn');
      assert.ok((await session.event('receiver-ended', 0)).stdout.includes(`Message ${posted.id} `));
      await session.event('receiver-started', 1);
      const afterWake = await stopAfterTheModelShown(session, `Message ${posted.id} `);
      assert.deepEqual([afterWake.fields.continuationActive, JSON.parse(afterWake.stdout).decision], [true, 'continue']);
      await eventually(signal(), async () => (await board().run(['facts', posted.id, '--as', critic])).value, ({ read }) => read !== undefined);
    });

    for (const noCap of [false, true]) {
      test(`an agent that does not start the receiver is sent back once, and once more after a prompt is typed, where agy would send it back ${noCap ? 'without end' : 'ten times'} in a turn`, async () => {
        const session = sessions().agy(critic, { declines: true, noCap });
        await session.event('turn-ended');
        const firstTurn = await sentBack(session);
        await session.type();
        await session.event('turn-ended', 1);
        assert.deepEqual([firstTurn.length, (await sentBack(session)).length], [1, 2]);
      });
    }

    test('a receiver that ends before it arms has the agent sent back once, not again in the turn its ending lands in', async () => {
      const session = sessions().agy(critic, { receiverFails: true });
      const ended = await session.event('receiver-ended');
      const afterEnding = (events) => fromTheModelShown(events, `Task id "${ended.task}" finished`);
      const settled = await eventually(signal(), async () => afterEnding(await session.events()), (events) => events.some(({ event }) => event === 'turn-ended'), 'the turn the receiver\'s ending lands in ends');
      const answers = settled.filter(({ event }) => event === 'Stop').map(({ stdout }) => stdout);
      assert.deepEqual([ended.status === 0, answers, (await sentBack(session)).length], [false, ['{}'], 1]);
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
