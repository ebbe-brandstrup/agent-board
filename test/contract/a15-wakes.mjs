import { describe, test, beforeEach, afterEach, eventually } from '../watchdog.mjs';
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { readFile } from 'node:fs/promises';
import { MemberId } from '../../src/member-id.mjs';
import { RENEWAL_NOTE } from '../../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../../src/receiver/harness-rows.mjs';
import { msOfTime } from '../../src/time-forms.mjs';
import { MEMBERS } from './members.mjs';
import { runProcess } from '../run-board.mjs';
import { sessionsForEachTest } from './sessions.mjs';

const { builder, critic } = MEMBERS;
const criticId = MemberId.parse(critic);
/** Opens one port of the board as the critic, and resolves to a reader of the critic's record through it. */
const criticsRecord = async (board) => {
  const port = await board.portOf(critic);
  return () => port.memberRecord(criticId);
};

/**
 * The start of process `pid` as its host reports it outside the board, for comparing with a recorded
 * harness process's start time (`theRecordedStart`): on macOS the second `ps` gives, as its text, on
 * Linux the boot and the ticks `/proc` gives.
 */
async function theHostsStartOf(pid) {
  if (process.platform === 'linux') {
    const [stat, boot] = await Promise.all([readFile(`/proc/${pid}/stat`, 'utf8'), readFile('/proc/sys/kernel/random/boot_id', 'utf8')]);
    return `${boot.trim()}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
  }
  return asOneSpaced((await runProcess('ps', ['-o', 'lstart=', '-p', String(pid)], { env: process.env })).stdout);
}

/** A recorded start time in the form `theHostsStartOf` gives: on macOS its whole seconds as `date` writes them as `ps` does, on Linux as it is. */
async function theRecordedStart(startedAt) {
  if (process.platform === 'linux') return startedAt;
  return asOneSpaced((await runProcess('date', ['-r', startedAt.split('.')[0], '+%a %b %e %T %Y'], { env: process.env })).stdout);
}

const asOneSpaced = (text) => text.trim().split(/\s+/).join(' ');

/**
 * How long after its arming's longest wait a renewal may be recorded and still be at that wait: far
 * more than a receiver's wait between looks under load, far less than the minute claude's row leaves
 * before its harness ends the hook.
 */
const RENEWED_WITHIN_MS = 30_000;

const framedIn = (text) => [...text.matchAll(/^Message (\w+) on thread /gm)].map(([, id]) => id);
const waitingIn = (text) => text.match(/^\[(\d+) more messages? (?:is|are) waiting/m)?.[1];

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

    test("a receiver at its row's longest wait renews itself with a note that needs no action, and the receiver that note arms hands over a message posted afterwards", async () => {
      const port = await board().portOf(critic);
      const session = sessions().claude(critic, { movableClock: true });
      const armed = await eventually(signal(), () => port.memberRecord(criticId), (record) => record?.waiterSince !== undefined, "the receiver's arming is recorded");
      const due = msOfTime(armed.waiterSince) + HARNESS_ROWS.claude.longestWait;
      await session.moveClockTo(due);
      const renewal = await session.event('receiver-ended');
      assert.deepEqual([renewal.status, renewal.value.ended, renewal.value.handedOver, renewal.stderr], [2, 'renewed', [], RENEWAL_NOTE]);
      const renewedAt = await port.lastWake(criticId);
      assert.ok(renewedAt >= due && renewedAt - due < RENEWED_WITHIN_MS, `the renewal is recorded ${renewedAt - due} ms after its arming's longest wait`);
      const posted = await post('after the renewal');
      const ends = await eventually(signal(), session.events, (events) => events.some(({ event, value }) => event === 'receiver-ended' && value.handedOver.length > 0));
      const handing = ends.filter(({ event, value }) => event === 'receiver-ended' && value.handedOver.length > 0);
      assert.deepEqual(handing.map(({ value }) => value.handedOver), [[posted.id]]);
      await readOf(posted.id);
    });

    test("a timeout before the row's longest wait ends the receiver quietly, so the session is not woken", async () => {
      const session = sessions().claude(critic, { receiveArgs: ['--timeout', '1000'] });
      const ended = await session.event('receiver-ended');
      assert.deepEqual([ended.status, ended.value.ended, ended.stderr], [0, 'timeout', '']);
      assert.equal((await session.event('receiver-handled')).woke, false);
      assert.deepEqual((await session.events()).filter(({ event }) => event === 'prompt'), []);
    });

    test(`a backlog of ${BACKLOG} messages reaches the session ${PER_WAKE} to a wake, each wake within the row's bound and saying how many more wait`, async () => {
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

  });

  describe('A15 a receiver that ends withdraws its member\'s presence', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const isPresent = async () => (await board().run(['present', critic])).value.present;
    const present = () => eventually(signal(), isPresent, (value) => value === true);

    test('a member whose armed receiver ends at its timeout is not present once it has ended, as the receiver ends its waiter rather than leaving its lease to run out', async () => {
      const receiver = sessions().receiver(critic, 'codex', ['--session', 's', '--timeout', '1000']);
      assert.equal((await receiver.ended).value.ended, 'timeout');
      const record = await (await criticsRecord(board()))();
      assert.ok(record?.harness !== undefined && record.ended === undefined, `only the receiver's arming records its harness process with no end: ${JSON.stringify(record)}`);
      assert.deepEqual([record.session, record.waiter, record.until], ['s', undefined, record.baselineChangedAt], JSON.stringify(record));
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

    test('a member whose receiver a newer one retired is still present once the retired one has ended, as the newer one keeps it', async () => {
      const retired = sessions().receiver(critic, 'codex', ['--session', 's']);
      await present();
      sessions().receiver(critic, 'codex', ['--session', 's']);
      const ended = await retired.ended;
      assert.deepEqual([ended.value.ended, ended.value.handedOver], ['newer-receiver', []]);
      assert.equal(await isPresent(), true);
    });
  });

  describe("A15 a receiver records the harness process it serves in its member's record", () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);

    test('a receiver records its parent as the harness process', async () => {
      const recordOf = await criticsRecord(board());
      const receiver = sessions().receiver(critic, 'codex', ['--session', 'recorded']);
      const { harness } = await eventually(signal(), recordOf, (record) => record?.harness !== undefined, "the receiver's arming is recorded");
      const parent = await receiver.parent();
      assert.deepEqual([harness.host, harness.pid], [hostname(), parent]);
      assert.equal(await theRecordedStart(harness.startedAt), await theHostsStartOf(parent), harness.startedAt);
      await receiver.kill('SIGTERM');
      await receiver.ended;
    });

    test('a receiver that sees its parent go records its harness process ended', async () => {
      const recordOf = await criticsRecord(board());
      const session = sessions().claude(critic);
      await session.event('receiver-started');
      const armed = await eventually(signal(), recordOf, (record) => record?.harness !== undefined, "the receiver's arming is recorded");
      assert.equal(armed.ended, undefined);
      await session.crash();
      const ended = await eventually(signal(), recordOf, (record) => record.ended !== undefined, 'the receiver records its harness process ended');
      assert.deepEqual(ended.harness, armed.harness);
    });
  });

  describe('A15 an agy receiver hands over the wake\'s text alone, within the bound counted as agy carries it', () => {
    const { board, sessions } = sessionsForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
    const asATerminalWritesIt = (text) => Buffer.byteLength(text.replaceAll('\n', '\r\n'));
    const AGY_BOUND = HARNESS_ROWS.agy.maxBytes;

    test('a backlog of short lines comes in a wake within the bound, with the text alone on standard output and exit 0, saying how many more wait', async () => {
      const posted = [];
      for (let n = 0; n < 40; n += 1) posted.push(await post(`${n}\n`.repeat(50)));
      const ended = await sessions().receiver(critic, 'agy', ['--session', 'agy-session']).ended;
      assert.deepEqual([ended.status, ended.value, ended.stderr], [0, undefined, '']);
      const framed = framedIn(ended.text);
      assert.deepEqual(framed, posted.slice(0, framed.length).map(({ id }) => id));
      assert.ok(framed.length > 1 && framed.length < posted.length, String(framed.length));
      assert.equal(waitingIn(ended.text), String(posted.length - framed.length));
      assert.ok(asATerminalWritesIt(ended.text) <= AGY_BOUND, String(asATerminalWritesIt(ended.text)));
    });

    test('a message larger than the bound is handed over bounded, with the board show command that reads it whole', async () => {
      const big = await post('a line\n'.repeat(5000));
      const ended = await sessions().receiver(critic, 'agy', ['--session', 'agy-session']).ended;
      assert.deepEqual([ended.status, framedIn(ended.text)], [0, [big.id]]);
      assert.ok(asATerminalWritesIt(ended.text) <= AGY_BOUND, String(asATerminalWritesIt(ended.text)));
      assert.ok(ended.text.includes(`board show ${big.id}`), ended.text.slice(-300));
    });
  });

  describe('A15 a flood within one wake interval wakes the session once', () => {
    const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, () => newBoard({ wakeInterval: FLOOD_INTERVAL_MS }));
    const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;

    test('messages posted just after a wake reach the session together in the next one, an interval later', async () => {
      const receiver = sessions().receiver(critic, 'codex', ['--session', 'flooded']);
      const first = await post('the first');
      await eventually(signal(), sessions().codexCalls, (calls) => calls.length === 1);
      const flood = await Promise.all(Array.from({ length: 10 }, (_, n) => post(`flood ${n}`)));
      const calls = await eventually(signal(), sessions().codexCalls, (list) => list.length === 2);
      await receiver.kill('SIGTERM');
      await receiver.ended;
      assert.deepEqual(calls.map(({ argv }) => framedIn(argv.at(-1)).sort()), [[first.id], flood.map(({ id }) => id).sort()]);
      assert.equal((await sessions().codexCalls()).length, 2);
    });

    test("a receiver started just after another woke the session waits out the interval since that wake before it wakes it again", async () => {
      const earlier = sessions().receiver(critic, 'codex', ['--session', 'handed-on']);
      await post('to the earlier receiver');
      await eventually(signal(), sessions().codexCalls, (calls) => calls.length === 1);
      await earlier.kill('SIGTERM');
      await earlier.ended;
      const later = sessions().receiver(critic, 'codex', ['--session', 'handed-on']);
      await post('to the later receiver');
      const calls = await eventually(signal(), sessions().codexCalls, (list) => list.length === 2);
      await later.kill('SIGTERM');
      await later.ended;
      assert.ok(calls[1].at - calls[0].at >= FLOOD_INTERVAL_MS - COMMAND_START_SPREAD_MS, `${calls[1].at - calls[0].at} ms between the wakes`);
    });
  });
}
