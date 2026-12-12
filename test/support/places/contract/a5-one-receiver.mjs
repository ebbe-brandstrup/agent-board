import { describe, test, beforeEach, afterEach, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { isRunning, sessionsForEachTest } from './sessions.mjs';

const { builder, critic, orchestrator } = MEMBERS;

/** A5: one receiver per member, the newest, ending with its session; a message is handed over at least once across receivers and read once. */
export function a5OneReceiver(newBoard) {
  describe('A5 one receiver per member, the newest', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const presentNow = async () => (await board().run(['present', critic])).value.present;
    const retiredByANewer = (ended) => ended.status === 0 && ended.value.ended === 'newer-receiver' && ended.value.handedOver.length === 0;
    const gone = (pid) => eventually(signal(), async () => isRunning(pid), (running) => !running);

    test('of two receivers armed at once, one retires and the other alone hands the message over', async () => {
      const pair = [sessions().claude(critic), sessions().claude(critic)];
      const retired = await eventually(signal(), () => Promise.all(pair.map((session) => session.events())), (both) => both.some((events) => events.some(({ event }) => event === 'receiver-ended')));
      const loser = retired.findIndex((events) => events.some(({ event }) => event === 'receiver-ended'));
      assert.ok(retiredByANewer(retired[loser].find(({ event }) => event === 'receiver-ended')));
      const posted = await post('for whichever is newest');
      const winner = await pair[1 - loser].event('receiver-ended');
      assert.deepEqual([winner.status, winner.value.handedOver], [2, [posted.id]]);
    });

    test('a receiver stopped before it armed, resuming after its session died, does not arm, so the live session keeps its receiver', async () => {
      const dead = sessions().claude(critic, { stoppedBeforeStart: true });
      const { pid } = await dead.event('receiver-started');
      await dead.crash();
      const live = sessions().claude(critic);
      await eventually(signal(), presentNow, (present) => present);
      process.kill(pid, 'SIGCONT');
      await gone(pid);
      const posted = await post('for the live session');
      const handedOver = await live.event('receiver-ended');
      assert.deepEqual([handedOver.status, handedOver.value.handedOver], [2, [posted.id]]);
    });

    test('a receiver whose session dies while it waits ends by itself, handing nothing over', async () => {
      const session = sessions().claude(critic);
      const { pid } = await session.event('receiver-started');
      await eventually(signal(), presentNow, (present) => present);
      await session.crash();
      await gone(pid);
      const posted = await post('after the crash');
      assert.deepEqual(await sessions().nextHandedOver(critic), [posted.id]);
    });

    test('a receiver armed for a member with no inbox yet waits, and exits 0 at its timeout', async () => {
      const receiver = sessions().receiver(orchestrator, 'codex', ['--session', 'starting', '--timeout', '1500']);
      assert.deepEqual(await receiver.ended, { status: 0, value: { read: [], queued: [], refused: [], handedOver: [], failed: [], ended: 'timeout' }, stderr: '' });
    });
  });
}
