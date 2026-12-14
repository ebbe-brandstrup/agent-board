import { describe, test, beforeEach, afterEach, eventually } from '../watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from './members.mjs';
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

    test('claude: a message larger than the row carries wakes the session with its start and the command that shows it whole, and is read', async () => {
      const session = sessions().claude(critic);
      const big = await post('y'.repeat(120_000));
      const { status, stderr } = await session.event('receiver-ended');
      assert.equal(status, 2);
      assert.ok(Buffer.byteLength(stderr) <= 50_000, Buffer.byteLength(stderr));
      assert.ok(stderr.includes(`board show ${big.id} --as ${critic}]\nEnd of message ${big.id}.`), stderr.slice(-300));
      await readOf(big.id);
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
      assert.deepEqual([ended.status, ended.stdout, ended.stderr], [0, framed, ''], `${JSON.stringify(ended)} where ${await session.told()}`);
      assert.ok((await session.event('injected', 1)).content.includes(framed.replaceAll('\n', '\r\n')), await session.told());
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

    test('codex: a queue that fails is reported and the message is handed again at the next look, so a queue that then succeeds takes it, and it stays unread for the next session', async () => {
      const failing = sessions().receiver(critic, 'codex', ['--session', 's'], { STAND_IN_CODEX_STATUS: '1' });
      const stuck = await post('fails');
      const calls = await eventually(signal(), sessions().codexCalls, (list) => list.length >= 2);
      await failing.kill('SIGTERM');
      const { status, value } = await failing.ended;
      assert.ok(calls.every(({ argv }) => argv.at(-1) === frameOf(stuck, 'fails')), JSON.stringify(calls.map(({ argv }) => argv.at(-1))));
      assert.deepEqual([status, value.handedOver, value.ended], [0, [], 'stopped']);
      assert.ok(value.failed.length >= 2 && value.failed.every((failed) => failed.id === stuck.id && failed.status === 1), JSON.stringify(value.failed));
      const failedCalls = (await sessions().codexCalls()).length;
      const again = sessions().receiver(critic, 'codex', ['--session', 's']);
      await eventually(signal(), sessions().codexCalls, (list) => list.length > failedCalls);
      await again.kill('SIGTERM');
      assert.deepEqual((await again.ended).value.handedOver, [stuck.id]);
      assert.equal((await sessions().nextHandedOver(critic))[0], stuck.id);
    });

    test('codex: a message larger than one argument may hold is handed over as its start and the command that shows it whole', async () => {
      const big = await post('x'.repeat(200_000));
      const after = await post('small');
      const receiver = sessions().receiver(critic, 'codex', ['--session', 's']);
      const calls = await eventually(signal(), sessions().codexCalls, (list) => list.length === 2);
      await receiver.kill('SIGTERM');
      const message = calls[0].argv.at(-1);
      assert.ok(Buffer.byteLength(message) <= 100_000, Buffer.byteLength(message));
      assert.match(message, new RegExp(`board show ${big.id} --as ${critic}`));
      assert.equal(calls[1].argv.at(-1), frameOf(after, 'small'));
      assert.deepEqual((await receiver.ended).value.handedOver, [big.id, after.id]);
    });
  });
}
