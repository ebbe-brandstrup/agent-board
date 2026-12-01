import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { eventually } from '../local/board-factory.mjs';
import { MEMBERS } from './members.mjs';
import { CASE_MS, isRunning, sessionsForEachTest } from './sessions.mjs';

const { builder, critic, orchestrator } = MEMBERS;

/** A5: one receiver per member, the newest, ending with its session; a message is handed over at least once across receivers and read once. */
export function a5OneReceiver(newBoard) {
  describe('A5 one receiver per member, the newest', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const presentNow = async () => (await board().run(['present', critic])).value.present;
    const retiredByANewer = (ended) => ended.status === 0 && ended.value.ended === 'newer-receiver' && ended.value.handedOver.length === 0;
    const gone = (pid) => eventually(signal(), async () => isRunning(pid), (running) => !running);

    test('three arms in a row leave one live receiver, the newest, which alone hands the next message over', { timeout: CASE_MS }, async () => {
      const first = sessions().claude(critic);
      await eventually(signal(), presentNow, (present) => present);
      const second = sessions().claude(critic);
      assert.ok(retiredByANewer(await first.event('receiver-ended')));
      const third = sessions().claude(critic);
      assert.ok(retiredByANewer(await second.event('receiver-ended')));
      const posted = await post('for the newest');
      const handedOver = await third.event('receiver-ended');
      assert.deepEqual([handedOver.status, handedOver.value.handedOver], [2, [posted.id]]);
      for (const earlier of [first, second]) assert.equal((await earlier.events()).filter(({ event }) => event === 'receiver-ended').length, 1);
    });

    test('of two receivers armed at once, one retires and the other alone hands the message over', { timeout: CASE_MS }, async () => {
      const pair = [sessions().claude(critic), sessions().claude(critic)];
      const retired = await eventually(signal(), () => Promise.all(pair.map((session) => session.events())), (both) => both.some((events) => events.some(({ event }) => event === 'receiver-ended')));
      const loser = retired.findIndex((events) => events.some(({ event }) => event === 'receiver-ended'));
      assert.ok(retiredByANewer(retired[loser].find(({ event }) => event === 'receiver-ended')));
      const posted = await post('for whichever is newest');
      const winner = await pair[1 - loser].event('receiver-ended');
      assert.deepEqual([winner.status, winner.value.handedOver], [2, [posted.id]]);
    });

    test('a receiver stopped after it armed, resuming once a newer one is armed, hands nothing over, and the newer one hands over what waits', { timeout: CASE_MS }, async () => {
      const stale = sessions().claude(critic);
      const { pid } = await stale.event('receiver-started');
      await eventually(signal(), presentNow, (present) => present);
      process.kill(pid, 'SIGSTOP');
      try {
        const newer = sessions().claude(critic);
        const first = await post('for the newer one');
        assert.deepEqual((await newer.event('receiver-ended', 0)).value.handedOver, [first.id]);
        const waiting = await post('while the stale one is stopped');
        process.kill(pid, 'SIGCONT');
        assert.ok(retiredByANewer(await stale.event('receiver-ended')));
        assert.deepEqual((await newer.event('receiver-ended', 1)).value.handedOver, [waiting.id]);
      } finally {
        if (isRunning(pid)) process.kill(pid, 'SIGCONT');
      }
    });

    test('a receiver stopped before it armed, resuming after its session died, does not arm, so the live session keeps its receiver', { timeout: CASE_MS }, async () => {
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

    test("a session's end retires its own receiver, which hands nothing over and leaves the message unread", { timeout: CASE_MS }, async () => {
      const session = sessions().claude(critic);
      const { pid } = await session.event('receiver-started');
      await eventually(signal(), presentNow, (present) => present);
      await session.end();
      await gone(pid);
      const posted = await post('after the session');
      assert.deepEqual(await sessions().nextHandedOver(critic), [posted.id]);
    });

    test('a receiver whose session dies while it waits ends by itself, handing nothing over', { timeout: CASE_MS }, async () => {
      const session = sessions().claude(critic);
      const { pid } = await session.event('receiver-started');
      await eventually(signal(), presentNow, (present) => present);
      await session.crash();
      await gone(pid);
      const posted = await post('after the crash');
      assert.deepEqual(await sessions().nextHandedOver(critic), [posted.id]);
    });

    test('a message a displaced receiver is still handing over is handed over again by the newer one, and is read once', { timeout: CASE_MS }, async () => {
      const displaced = sessions().receiver(critic, 'codex', ['--session', 'old'], { STAND_IN_CODEX_HANG: '1' });
      const posted = await post('at least once');
      await eventually(signal(), sessions().codexCalls, (calls) => calls.length === 1);
      const newer = sessions().claude(critic);
      assert.deepEqual((await newer.event('receiver-ended', 0)).value.handedOver, [posted.id]);
      displaced.kill('SIGKILL');
      const facts = await eventually(signal(), async () => (await board().run(['facts', posted.id, '--as', critic])).value, ({ read }) => read !== undefined);
      assert.deepEqual(Object.keys(facts), ['delivered', 'read']);
      assert.deepEqual(await sessions().nextHandedOver(critic), []);
    });

    test('a receiver armed for a member with no inbox yet waits, and exits 0 at its timeout', { timeout: CASE_MS }, async () => {
      const started = Date.now();
      const receiver = sessions().receiver(orchestrator, 'claude', ['--timeout', '1500'], {}, JSON.stringify({ session_id: 'starting', hook_event_name: 'SessionStart', source: 'startup' }));
      assert.deepEqual(await receiver.ended, { status: 0, value: { read: [], queued: [], refused: [], handedOver: [], failed: [], ended: 'timeout' }, stderr: '' });
      assert.ok(Date.now() - started >= 1500);
    });
  });
}
