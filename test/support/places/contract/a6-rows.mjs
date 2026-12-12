import { describe, test, beforeEach, afterEach, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { sessionsForEachTest } from './sessions.mjs';

const { builder, critic } = MEMBERS;
const sendersLines = (text) => text.split('\n').map((line) => `| ${line}`).join('\n');
/** What a header says of a sender whose grants entry names no user, on each board, written out by hand. */
const VOUCHED = { credential: 'verified by the board by its credential', 'grants-alone': 'not verified, taken by the board on the grants alone' };
const frameOn = (newBoard) => ({ id, thread }, text) => `Message ${id} on thread ${thread} from ${builder}, ${VOUCHED[newBoard.verifiesSenders.withoutUser]}, ${sendersLines(text).length} characters follow:\n${sendersLines(text)}\nEnd of message ${id}.`;

/** A6: each harness row hands a message over without typing. */
export function a6Rows(newBoard) {
  const frameOf = frameOn(newBoard);
  describe('A6 each harness row hands a message over without typing', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const readOf = (id) => eventually(signal(), async () => (await board().run(['facts', id, '--as', critic])).value, ({ read }) => read !== undefined);

    test('claude: the receiver exits 2 with the framed text on standard error, and the receiver the prompt it wakes arms marks it read', async () => {
      const session = sessions().claude(critic);
      const posted = await post('your turn');
      const ended = await session.event('receiver-ended');
      assert.deepEqual([ended.status, ended.value, ended.stderr], [2, { read: [], queued: [], refused: [], handedOver: [posted.id], failed: [], ended: 'handed-over' }, frameOf(posted, 'your turn')]);
      assert.ok((await session.event('prompt')).prompt.includes(frameOf(posted, 'your turn')));
      await readOf(posted.id);
    });

    test('pi: the receiver prints the framed text for the extension, whose follow-up message the next receiver reads from its input', async () => {
      const session = sessions().pi(critic);
      const posted = await post('your turn');
      const ended = await session.event('receiver-ended');
      assert.deepEqual([ended.status, ended.value], [0, { read: [], queued: [], refused: [], handedOver: [posted.id], failed: [], ended: 'handed-over', text: frameOf(posted, 'your turn') }]);
      assert.equal((await session.event('follow-up')).text, frameOf(posted, 'your turn'));
      await readOf(posted.id);
    });

    test('agy: the plugin has the session start a receiver, whose standard output alone wakes it, in the transcript with \\r\\n line ends, and its PostInvocation hook marks the message read', async () => {
      const session = sessions().agy(critic);
      await session.event('allowed');
      const posted = await post('your turn');
      const ended = await session.event('receiver-ended');
      const framed = frameOf(posted, 'your turn');
      assert.deepEqual([ended.status, ended.stdout, ended.stderr], [0, framed, '']);
      assert.ok((await session.event('injected', 1)).content.includes(framed.replaceAll('\n', '\r\n')));
      await readOf(posted.id);
    });

    test('codex: the receiver queues each message on its session with codex queue once, and goes on until it is stopped', async () => {
      const receiver = sessions().receiver(critic, 'codex', ['--session', 'codex-thread-7']);
      const [first, second] = [await post('one'), await post('two')];
      const calls = await eventually(signal(), sessions().codexCalls, (list) => list.length === 2);
      assert.deepEqual(calls.map(({ argv }) => argv), [
        ['queue', '--thread', 'codex-thread-7', '--message', frameOf(first, 'one')],
        ['queue', '--thread', 'codex-thread-7', '--message', frameOf(second, 'two')],
      ]);
      await receiver.kill('SIGTERM');
      assert.deepEqual(await receiver.ended, { status: 0, value: { read: [], queued: [], refused: [], handedOver: [first.id, second.id], failed: [], ended: 'stopped' }, stderr: '' });
      assert.equal((await sessions().codexCalls()).length, 2);
    });
  });
}
