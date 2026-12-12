import { describe, test, beforeEach, afterEach, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { RENEWAL_NOTE } from '../../../../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../../../../src/receiver/harness-rows.mjs';
import { MEMBERS } from '../../values/members.mjs';
import { sessionsForEachTest } from './sessions.mjs';

const { builder, critic } = MEMBERS;

/** How long into its process a case's receiver runs before its clock reaches its row's longest wait. */
const LONGEST_WAIT_REACHED_AFTER_MS = 1500;

/** A15: an idle session stays reachable, and a receiver that ends withdraws its member's presence. */
export function a15Wakes(newBoard) {
  describe('A15 an idle session stays reachable', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const readOf = (id) => eventually(signal(), async () => (await board().run(['facts', id, '--as', critic])).value, ({ read }) => read !== undefined);

    test("a receiver at its row's longest wait renews itself with a note that needs no action, and the receiver that note arms hands over a message posted afterwards", async () => {
      const session = sessions().claude(critic, { clockAhead: { after: LONGEST_WAIT_REACHED_AFTER_MS, by: HARNESS_ROWS.claude.longestWait } });
      const renewal = await session.event('receiver-ended');
      assert.deepEqual([renewal.status, renewal.value.ended, renewal.value.handedOver, renewal.stderr], [2, 'renewed', [], RENEWAL_NOTE]);
      const posted = await post('after the renewal');
      const ends = await eventually(signal(), session.events, (events) => events.some(({ event, value }) => event === 'receiver-ended' && value.handedOver.length > 0));
      const handing = ends.filter(({ event, value }) => event === 'receiver-ended' && value.handedOver.length > 0);
      assert.deepEqual(handing.map(({ value }) => value.handedOver), [[posted.id]]);
      await readOf(posted.id);
    });
  });

  describe('A15 a receiver that ends withdraws its member\'s presence', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const isPresent = async () => (await board().run(['present', critic])).value.present;
    const present = () => eventually(signal(), isPresent, (value) => value === true);

    test('a member whose armed receiver ends at its timeout is not present once it has ended, though its lease has not run out', async () => {
      const receiver = sessions().receiver(critic, 'codex', ['--session', 's', '--timeout', '1000']);
      await present();
      assert.equal((await receiver.ended).value.ended, 'timeout');
      assert.equal(await isPresent(), false);
    });

    test('a member whose armed receiver is stopped by SIGTERM, SIGINT or SIGHUP is not present once it has ended', async () => {
      for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
        const receiver = sessions().receiver(critic, 'codex', ['--session', `stopped-by-${name}`]);
        await present();
        await receiver.kill(name);
        assert.equal((await receiver.ended).value.ended, 'stopped', name);
        assert.equal(await isPresent(), false, name);
      }
    });
  });
}
