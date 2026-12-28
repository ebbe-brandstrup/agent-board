import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
/** A text longer than a pipe holds, so a command reads it from standard input in several chunks. */
const LONGER_THAN_A_PIPE = 'three '.repeat(50_000);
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

    test('A3 posts, one of them long and read from standard input, made while their recipient is not listening are handed over once each, in order, and the read and the reply show in their facts', async () => {
      const on = await opened();
      const texts = ['one', 'two', LONGER_THAN_A_PIPE];
      const posted = [];
      for (const text of texts.slice(0, -1)) posted.push(await on.run(['post', '--from', builder, '--to', critic, text]));
      posted.push(await on.run(['post', '--from', builder, '--to', critic, '-'], { stdin: texts.at(-1) }));
      assert.deepEqual(posted.map(({ status, value }) => [status, Object.keys(value).sort(), value.thread === value.id]), texts.map(() => [0, ['id', 'thread'], true]));
      const heard = [];
      for (const _ of texts) heard.push(await on.run(['listen', '--as', critic]));
      assert.deepEqual(heard.map(({ status, value }) => [status, value.id, value.from, value.thread, value.text.length]), posted.map(({ value }, index) => [0, value.id, builder, value.thread, texts[index].length]));
      assert.ok(heard.every(({ value }, index) => value.text === texts[index]), 'each text is handed over as it was posted');
      assert.deepEqual(await on.run(['listen', '--as', critic, '--timeout', String(NONE_WITHIN_MS)]), { status: 0, value: { none: true } });
      const [first] = posted.map(({ value }) => value.id);
      assert.deepEqual(await on.run(['read', first, '--as', critic]), { status: 0, value: { read: first } });
      const reply = await on.run(['post', '--from', critic, '--to', builder, '--reply-to', first, 'got it']);
      assert.deepEqual([reply.status, reply.value.thread], [0, first]);
      const facts = await on.run(['facts', first, '--as', builder]);
      assert.deepEqual([facts.status, Object.keys(facts.value).sort()], [0, ['answered', 'delivered', 'read']]);
    });
  });
}
