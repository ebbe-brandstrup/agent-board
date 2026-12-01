import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { eventually } from '../local/board-factory.mjs';
import { MEMBERS } from './members.mjs';
import { CASE_MS, readCommand, sessionsForEachTest } from './sessions.mjs';

const { builder, critic } = MEMBERS;

/** A4: read is written only after the session has the message, and a message is settled by its read alone. */
export function a4Read(newBoard) {
  describe('A4 read is written only after the session has the message', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const factsOf = async (id) => (await board().run(['facts', id, '--as', critic])).value;
    const readOf = (id) => eventually(signal(), () => factsOf(id), ({ read }) => read !== undefined).then(({ read }) => read);

    test("a receiver killed during its hand-over leaves the message unread, and the member's next session is handed it", { timeout: CASE_MS }, async () => {
      const killed = sessions().receiver(critic, 'codex', ['--session', 's'], { STAND_IN_CODEX_HANG: '1' });
      const posted = await post('hand me over');
      const [handOverUnderWay] = await eventually(signal(), sessions().codexCalls, (calls) => calls.length === 1);
      killed.kill('SIGKILL');
      process.kill(handOverUnderWay.pid, 'SIGKILL');
      await killed.ended;
      assert.deepEqual(Object.keys(await factsOf(posted.id)), ['delivered']);
      assert.deepEqual(await sessions().nextHandedOver(critic), [posted.id]);
    });

    test('read is written once, by the prompt that carries the message, and a read message is handed over no more', { timeout: CASE_MS }, async () => {
      const posted = await post('read me once');
      assert.deepEqual(await sessions().nextHandedOver(critic), [posted.id]);
      const [{ argv }] = await sessions().codexCalls();
      const prompt = `the session's prompt: ${argv.at(-1)}`;
      assert.deepEqual(await runReadHook(board().envOf(critic), prompt), { read: [posted.id], queued: [], refused: [] });
      const read = await readOf(posted.id);
      assert.deepEqual(await runReadHook(board().envOf(critic), prompt), { read: [posted.id], queued: [], refused: [] });
      assert.equal((await factsOf(posted.id)).read, read);
      assert.deepEqual(await sessions().nextHandedOver(critic), []);
    });

    test('a hand-over to a session that has ended writes no read, and a new session is handed the message its ended session never read, and reads it', { timeout: CASE_MS }, async () => {
      const gone = sessions().claude(critic, { ended: true });
      const posted = await post('nobody is there');
      const ended = await gone.event('receiver-ended');
      assert.deepEqual([ended.status, ended.value.handedOver], [2, [posted.id]]);
      assert.deepEqual(Object.keys(await factsOf(posted.id)), ['delivered']);
      assert.deepEqual((await gone.events()).map(({ event }) => event), ['receiver-started', 'receiver-ended']);

      const next = sessions().claude(critic);
      assert.deepEqual((await next.event('receiver-ended')).value.handedOver, [posted.id]);
      assert.equal(typeof (await readOf(posted.id)), 'string');
    });

    test('a session taken up again under its id in a new process, after its hand-over was lost with the old one, is handed the message once and reads it', { timeout: CASE_MS }, async () => {
      const gone = sessions().claude(critic, { ended: true, id: 'resumed-session' });
      const posted = await post('lost with its process');
      assert.deepEqual((await gone.event('receiver-ended')).value.handedOver, [posted.id]);
      await gone.end();

      const resumed = sessions().claude(critic, { id: 'resumed-session', source: 'resume' });
      assert.deepEqual((await resumed.event('receiver-ended')).value.handedOver, [posted.id]);
      assert.equal(typeof (await readOf(posted.id)), 'string');
    });

    test('the receiver a prompt arms writes read for what the prompt carries, and hands over the next message', { timeout: CASE_MS }, async () => {
      const first = await post('one');
      const session = sessions().claude(critic);
      assert.deepEqual((await session.event('receiver-ended', 0)).value.handedOver, [first.id]);
      const second = await post('two');
      const secondEnded = await session.event('receiver-ended', 1);
      assert.deepEqual([secondEnded.value.read, secondEnded.value.handedOver], [[first.id], [second.id]]);
    });

    test('a prompt that holds no message marks nothing read', { timeout: CASE_MS }, async () => {
      const posted = await post('unseen');
      assert.deepEqual(await runReadHook(board().envOf(critic), `what is next after ${posted.id} on thread ${posted.thread} from ${builder}?`), { read: [], queued: [], refused: [] });
      assert.deepEqual(Object.keys(await factsOf(posted.id)), ['delivered']);
    });
  });
}

/** Runs the codex read door as Codex runs its UserPromptSubmit hook, with the event on standard input. */
async function runReadHook(env, prompt) {
  const child = spawn('/bin/sh', ['-c', readCommand(critic, 'codex')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }));
  const [status] = await once(child, 'close');
  assert.equal(status, 0, stdout);
  return JSON.parse(stdout);
}
