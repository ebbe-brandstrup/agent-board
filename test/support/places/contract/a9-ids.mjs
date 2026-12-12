import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { longestMemberId, MAX_MEMBER_ID_LENGTH, MAX_SEGMENT_LENGTH } from '../../../../src/member-id.mjs';

const { builder, critic, studioCritic } = MEMBERS;
const MALFORMED = ['a.b', 'a b', '*', '>', 'a//b', 'a/', 'a\\b', `run/${'a'.repeat(MAX_SEGMENT_LENGTH + 1)}`, `${'a/'.repeat(MAX_MEMBER_ID_LENGTH)}a`];
const LONGEST = longestMemberId().toString();

/** Every member argument of every subcommand, with a malformed id in its place. */
function invocationsWith(bad) {
  return [
    ['post', '--from', bad, '--to', critic, 'x'],
    ['post', '--from', builder, '--to', bad, 'x'],
    ['listen', '--as', bad, '--timeout', '0'],
    ['read', '01ARYZ6S41TSV4RRFFQ69G5FAV', '--as', bad],
    ['heartbeat', '--as', bad],
    ['present', bad],
    ['posts', '--as', bad, '--from', builder],
    ['posts', '--as', critic, '--from', bad],
  ];
}

/** A9: member ids refuse what cannot land everywhere, and a three-segment id works throughout. */
export function a9Ids(newBoard) {
  describe('A9 member ids refuse what cannot land everywhere', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('a malformed member id in any member argument is refused as bad-member with exit 1', async () => {
      for (const bad of MALFORMED) {
        for (const args of invocationsWith(bad)) {
          const { status, value } = await board().run(args);
          assert.deepEqual([status, value.refused], [1, 'bad-member'], args.join(' '));
        }
      }
    });

    test('the longest member id posts, listens and has its facts read', async () => {
      await board().grant({ members: { [LONGEST]: { address: [builder] }, [builder]: { address: [LONGEST] } } }, 'longest');
      const sent = await board().run(['post', '--from', builder, '--to', LONGEST, 'to the longest']);
      assert.equal(sent.status, 0, JSON.stringify(sent.value));
      const heard = await board().run(['listen', '--as', LONGEST, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.from], [sent.value.id, builder]);
      const back = await board().run(['post', '--from', LONGEST, '--to', builder, '--reply-to', sent.value.id, 'from the longest']);
      assert.equal(back.status, 0, JSON.stringify(back.value));
      assert.equal(typeof (await board().run(['facts', sent.value.id, '--as', builder])).value.answered, 'string');
    });

    test('a three-segment member id posts and listens', async () => {
      const toStudio = await board().run(['post', '--from', builder, '--to', studioCritic, 'hello studio']);
      assert.equal(toStudio.status, 0);
      const heard = await board().run(['listen', '--as', studioCritic, '--timeout', '2000']);
      assert.deepEqual(heard.value, { id: toStudio.value.id, from: builder, thread: toStudio.value.thread, text: 'hello studio', verifiedBy: newBoard.verifiesSenders.withoutUser });
      const fromStudio = await board().run(['post', '--from', studioCritic, '--to', builder, '--reply-to', toStudio.value.id, 'hello builder']);
      assert.equal(fromStudio.status, 0);
      const back = await board().run(['listen', '--as', builder, '--timeout', '2000']);
      assert.deepEqual([back.value.from, back.value.thread], [studioCritic, toStudio.value.id]);
    });
  });
}
