import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { RENEWAL_NOTE } from '../../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../../src/receiver/harness-rows.mjs';
import { HEARTBEAT_TTL_MS } from '../../src/receiver/receiver.mjs';
import { eventually } from '../local/board-factory.mjs';
import { MEMBERS } from './members.mjs';
import { CASE_MS, sessionsForEachTest } from './sessions.mjs';

const { builder, critic } = MEMBERS;
const framedIn = (text) => [...text.matchAll(/^Message (\w+) on thread /gm)].map(([, id]) => id);
const waitingIn = (text) => text.match(/^\[(\d+) more messages? (?:is|are) waiting/m)?.[1];

/** How long into its process a case's receiver runs before its clock reaches its row's longest wait. */
const LONGEST_WAIT_REACHED_AFTER_MS = 1500;
/** How many messages of `BACKLOG_TEXT` one claude wake carries: four frames of it fit in 50,000 bytes and five do not. */
const PER_WAKE = 4;
const BACKLOG_TEXT = 'x'.repeat(11_000);
/** More messages than Claude Code wakes for in quick succession by default. */
const BACKLOG = 4 * PER_WAKE + 2;
/**
 * How much later one `codex` call may start after its wake than another does: each wake is timed
 * when it is committed, and the stand-in when its process has started.
 */
const COMMAND_START_SPREAD_MS = 1000;
/** A wake interval long enough that a flood posted at once all lands within it. */
const FLOOD_INTERVAL_MS = 5000;

/** A15: an idle session stays reachable, and what a receiver pushes into it is bounded. */
export function a15Wakes(newBoard) {
  describe('A15 an idle session stays reachable, and a wake is bounded', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const readOf = (id) => eventually(signal(), async () => (await board().run(['facts', id, '--as', critic])).value, ({ read }) => read !== undefined);

    test("a receiver at its row's longest wait renews itself with a note that needs no action, and the receiver that note arms hands over a message posted afterwards", { timeout: CASE_MS }, async () => {
      const session = sessions().claude(critic, { clockAhead: { after: LONGEST_WAIT_REACHED_AFTER_MS, by: HARNESS_ROWS.claude.longestWait } });
      const renewal = await session.event('receiver-ended');
      assert.deepEqual([renewal.status, renewal.value.ended, renewal.value.handedOver, renewal.stderr], [2, 'renewed', [], RENEWAL_NOTE]);
      const posted = await post('after the renewal');
      const ends = await eventually(signal(), session.events, (events) => events.some(({ event, value }) => event === 'receiver-ended' && value.handedOver.length > 0));
      const handing = ends.filter(({ event, value }) => event === 'receiver-ended' && value.handedOver.length > 0);
      assert.deepEqual(handing.map(({ value }) => value.handedOver), [[posted.id]]);
      await readOf(posted.id);
    });

    test("a timeout before the row's longest wait ends the receiver quietly, so the session is not woken", { timeout: CASE_MS }, async () => {
      const session = sessions().claude(critic, { receiveArgs: ['--timeout', '1000'] });
      const ended = await session.event('receiver-ended');
      assert.deepEqual([ended.status, ended.value.ended, ended.stderr], [0, 'timeout', '']);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.deepEqual((await session.events()).filter(({ event }) => event === 'prompt'), []);
    });

    test(`a backlog of ${BACKLOG} messages reaches the session ${PER_WAKE} to a wake, each wake within the row's bound and saying how many more wait`, { timeout: 2 * CASE_MS }, async () => {
      const posted = [];
      for (let n = 0; n < BACKLOG; n += 1) posted.push(await post(BACKLOG_TEXT));
      const session = sessions().claude(critic);
      const wakes = Math.ceil(BACKLOG / PER_WAKE);
      await session.event('prompt', wakes - 1);
      await readOf(posted.at(-1).id);
      const ended = (await session.events()).filter(({ event, status }) => event === 'receiver-ended' && status === 2);
      assert.deepEqual(ended.map(({ stderr }) => framedIn(stderr).length), [4, 4, 4, 4, 2]);
      assert.deepEqual(ended.flatMap(({ stderr }) => framedIn(stderr)), posted.map(({ id }) => id));
      assert.ok(ended.every(({ stderr }) => Buffer.byteLength(stderr) <= 50_000), ended.map(({ stderr }) => Buffer.byteLength(stderr)).join(', '));
      assert.deepEqual(ended.map(({ stderr }) => waitingIn(stderr)), ['14', '10', '6', '2', undefined]);
    });

    test('a member whose receiver no longer runs stops being present, and a post requiring a listener is refused', { timeout: HEARTBEAT_TTL_MS + CASE_MS }, async () => {
      const receiver = sessions().receiver(critic, 'codex', ['--session', 's', '--timeout', '1000']);
      await eventually(signal(), () => board().run(['present', critic]), ({ value }) => value.present === true);
      assert.equal((await receiver.ended).value.ended, 'timeout');
      await eventually(signal(), () => board().run(['present', critic]), ({ value }) => value.present === false);
      const required = await board().run(['post', '--from', builder, '--to', critic, '--require-listener', 'anyone there?']);
      assert.deepEqual([required.status, required.value.refused], [1, 'no-listener']);
    });
  });

  describe('A15 a flood within one wake interval wakes the session once', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, () => newBoard({ wakeInterval: FLOOD_INTERVAL_MS }));
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;

    test('messages posted just after a wake reach the session together in the next one, an interval later', { timeout: CASE_MS }, async () => {
      const receiver = sessions().receiver(critic, 'codex', ['--session', 'flooded']);
      const first = await post('the first');
      await eventually(signal(), sessions().codexCalls, (calls) => calls.length === 1);
      const flood = await Promise.all(Array.from({ length: 10 }, (_, n) => post(`flood ${n}`)));
      const calls = await eventually(signal(), sessions().codexCalls, (list) => list.length === 2);
      receiver.kill('SIGTERM');
      await receiver.ended;
      assert.deepEqual(calls.map(({ argv }) => framedIn(argv.at(-1)).sort()), [[first.id], flood.map(({ id }) => id).sort()]);
      assert.equal((await sessions().codexCalls()).length, 2);
    });

    test("a receiver started just after another woke the session waits out the interval since that wake before it wakes it again", { timeout: CASE_MS }, async () => {
      const earlier = sessions().receiver(critic, 'codex', ['--session', 'handed-on']);
      await post('to the earlier receiver');
      await eventually(signal(), sessions().codexCalls, (calls) => calls.length === 1);
      earlier.kill('SIGTERM');
      await earlier.ended;
      const later = sessions().receiver(critic, 'codex', ['--session', 'handed-on']);
      await post('to the later receiver');
      const calls = await eventually(signal(), sessions().codexCalls, (list) => list.length === 2);
      later.kill('SIGTERM');
      await later.ended;
      assert.ok(calls[1].at - calls[0].at >= FLOOD_INTERVAL_MS - COMMAND_START_SPREAD_MS, `${calls[1].at - calls[0].at} ms between the wakes`);
    });
  });
}
