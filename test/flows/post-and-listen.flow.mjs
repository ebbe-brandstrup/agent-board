import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
/** The longest member id the board takes: 255 characters, in segments of at most 64 joined by `/`. */
const LONGEST = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64), 'd'.repeat(60)].join('/');
/** The largest text the board takes, in bytes. */
const MIB = 1024 * 1024;
/** How long the look that is expected to find nothing waits. */
const NONE_WITHIN_MS = 300;

const boards = flowBoards();

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`post and listen, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());
    const opened = async () => {
      board = await openBoard();
      await board.grant(GRANTS);
      await board.start();
      return board;
    };

    test('A3 posts made while their recipient is not listening are handed over once each, in order, and the read and the reply show in their facts', async () => {
      const on = await opened();
      const texts = ['one', 'two', 'three'];
      const posted = [];
      for (const text of texts) posted.push(await on.run(['post', '--from', builder, '--to', critic, text]));
      assert.deepEqual(posted.map(({ status, value }) => [status, Object.keys(value).sort(), value.thread === value.id]), texts.map(() => [0, ['id', 'thread'], true]));
      const heard = [];
      for (const _ of texts) heard.push(await on.run(['listen', '--as', critic]));
      assert.deepEqual(heard.map(({ status, value }) => [status, value.id, value.from, value.thread, value.text]), posted.map(({ value }, index) => [0, value.id, builder, value.thread, texts[index]]));
      assert.deepEqual(await on.run(['listen', '--as', critic, '--timeout', String(NONE_WITHIN_MS)]), { status: 0, value: { none: true } });
      const [first] = posted.map(({ value }) => value.id);
      assert.deepEqual(await on.run(['read', first, '--as', critic]), { status: 0, value: { read: first } });
      const reply = await on.run(['post', '--from', critic, '--to', builder, '--reply-to', first, 'got it']);
      assert.deepEqual([reply.status, reply.value.thread], [0, first]);
      const facts = await on.run(['facts', first, '--as', builder]);
      assert.deepEqual([facts.status, Object.keys(facts.value).sort()], [0, ['answered', 'delivered', 'read']]);
    });

    test('a text of exactly 1 MiB, of the character a request escapes longest, read from standard input, is handed over whole', async () => {
      const on = await opened();
      const text = '\u0001'.repeat(MIB);
      const posted = await on.run(['post', '--from', builder, '--to', critic, '-'], { stdin: text });
      assert.equal(posted.status, 0, JSON.stringify(posted.value));
      const heard = await on.run(['listen', '--as', critic]);
      assert.deepEqual([heard.value.id, heard.value.text === text], [posted.value.id, true]);
    });

    test('A9 the longest member id posts, listens and has its facts read', async () => {
      const on = await opened();
      await on.grant({ members: { [LONGEST]: { address: [builder] }, [builder]: { address: [LONGEST] } } }, 'longest');
      const sent = await on.run(['post', '--from', builder, '--to', LONGEST, 'to the longest']);
      assert.equal(sent.status, 0, JSON.stringify(sent.value));
      const heard = await on.run(['listen', '--as', LONGEST]);
      assert.deepEqual([heard.value.id, heard.value.from], [sent.value.id, builder]);
      const back = await on.run(['post', '--from', LONGEST, '--to', builder, '--reply-to', sent.value.id, 'from the longest']);
      assert.equal(back.status, 0, JSON.stringify(back.value));
      assert.equal(typeof (await on.run(['facts', sent.value.id, '--as', builder])).value.answered, 'string');
    });
  });
}
