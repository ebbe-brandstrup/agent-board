import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { commandPath } from '../support/places/commands.mjs';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { runProcess } from '../support/places/run-board.mjs';
import { CRITICS_PLACE, MEMBERS, OWNER, OWNER_GRANTS } from '../support/values/members.mjs';

const { critic } = MEMBERS;

for (const [kind, openBoard] of Object.entries(flowBoards())) {
  describe(`an owner's conversations as threads, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());

    test('an owner finds an agent, starts two asks that one wake hands over, and follows them by their threads as each is answered, one answer is moved, and one is finished and takes a later message', async () => {
      board = await openBoard();
      await board.grant(OWNER_GRANTS);
      await board.start();
      const saying = async (...args) => {
        const { status, value } = await board.run(args);
        assert.equal(status, 0, JSON.stringify(value));
        return value;
      };
      const [agent] = (await saying('members', '--as', OWNER)).members;
      assert.deepEqual([agent.id, agent.project, agent.effort], [critic, CRITICS_PLACE.project, CRITICS_PLACE.effort]);

      const ask = async (text) => (await saying('post', '--from', OWNER, '--to', agent.id, text)).id;
      const [node, docs] = [await ask('bump node'), await ask('fix the docs')];
      const shown = async (...limits) => (await saying('threads', '--as', OWNER, ...limits)).threads.map(({ id, project, effort, lastFrom, unread, finished }) => ({ id, project, effort, lastFrom, unread, finished }));
      const row = (id, fields) => ({ id, ...CRITICS_PLACE, lastFrom: critic, unread: 0, finished: false, ...fields });
      assert.deepEqual(await shown(), [row(docs, { lastFrom: OWNER }), row(node, { lastFrom: OWNER })]);

      const receiver = await runProcess(process.execPath, [commandPath('board-receive'), '--as', critic, '--harness', 'pi', '--session', 'a-pi-session', '--session-start', 'startup'], { env: board.envOf(critic), stdin: '' });
      const { text: wake } = JSON.parse(receiver.stdout);
      assert.deepEqual([node, docs].map((id) => wake.includes(id)), [true, true]);

      const answer = async (id, text) => (await saying('post', '--from', critic, '--to', OWNER, '--reply-to', id, text)).id;
      await answer(node, 'bumped');
      const strayed = await answer(docs, 'and npm too');
      assert.deepEqual(await shown(), [row(docs, { unread: 1 }), row(node, { unread: 1 })]);

      await saying('file', strayed, node, '--as', critic);
      assert.deepEqual(await shown(), [row(node, { unread: 2 }), row(docs, { lastFrom: OWNER })]);
      const { posts } = await saying('thread', node, '--as', OWNER);
      assert.deepEqual(posts.map(({ text }) => text), ['bump node', 'bumped', 'and npm too']);

      await saying('finish', node, '--as', OWNER);
      assert.deepEqual((await shown('--open')).map(({ id }) => id), [docs]);
      await saying('post', '--from', critic, '--to', OWNER, '--thread', node, 'it broke the build');
      assert.deepEqual(await shown('--open'), [row(node, { unread: 3 }), row(docs, { lastFrom: OWNER })]);
    });
  });
}
