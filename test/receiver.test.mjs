import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { wakeRoom, wakeText } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { ASKS, HEARTBEATS_PER_LEASE } from '../src/receiver/receiver-walk.mjs';
import { SessionId } from '../src/session-id.mjs';
import { boardAsks, critic, frameFor, INTERVAL, messageSaying, NEWER, RECEIVER, session, walked } from './support/values/receiver/walked.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const commits = (asks) => asks.filter(({ ask }) => ask === ASKS.commit);
const ids = (...messages) => messages.map(({ id }) => id.toString());

test('an exit row commits one wake handing each unread message to its session, hands them over in it, oldest first, settles nothing, and ends', async () => {
  const [message, later] = [messageSaying('ready'), messageSaying('later')];
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [message, later] }, asks);
  assert.deepEqual(outcome, { handedOver: ids(message, later), failed: [], ended: 'handed-over', exit: { stream: 'stderr', status: 2, text: wakeText([frameFor(message), frameFor(later)], 0) } });
  assert.deepEqual(commits(asks).map(({ session: to, ids: held }) => [to, held]), [[session, ids(message, later)]]);
});

test('a receiver starting a new run arms itself before it starts the run, and starts it before it waits for anything', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.claude, newRun: true }, { unread: [messageSaying('hi')] }, asks);
  assert.deepEqual(boardAsks(asks), ['arm', 'start-run', 'last-wake', 'heartbeat', 'next', 'next', 'count', 'commit', 'facts', 'heartbeat']);
  assert.deepEqual([asks.find(({ ask }) => ask === ASKS.arm).receiver, asks.find(({ ask }) => ask === ASKS.startRun).session], [RECEIVER, session]);
});

test('a receiver asks whether a message is read as its member, its recipient', async () => {
  const message = messageSaying('mine');
  const asks = [];
  await walked({ harness: HARNESS_ROWS.claude }, { unread: [message] }, asks);
  assert.deepEqual(asks.filter(({ ask }) => ask === ASKS.facts).map(({ reader, id }) => [reader, id.toString()]), [[critic, message.id.toString()]]);
});

test('a wake whose commit is refused, as another receiver of the session handed one of its messages first, is not made; the receiver looks again and hands the rest', async () => {
  const [taken, next] = [messageSaying('handed by another receiver'), messageSaying('next')];
  const unread = [taken, next];
  const handedElsewhere = (_ask, { commits: before }) => {
    if (before > 0) return true;
    unread.splice(unread.indexOf(taken), 1);
    return false;
  };
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread, commit: handedElsewhere }, asks);
  assert.deepEqual([outcome.handedOver, outcome.ended, outcome.exit.text], [ids(next), 'handed-over', wakeText([frameFor(next)], 0)]);
  assert.deepEqual(commits(asks).map(({ ids: held }) => held), [ids(taken, next), ids(next)]);
});

test('a receiver whose commit the board refuses while it still holds the last wake the commit followed waits an interval before it looks again', async () => {
  const asks = [];
  const lastWake = () => 0;
  const outcome = await walked({ harness: HARNESS_ROWS.claude, timeout: 3500 }, { unread: [messageSaying('never committed')], commit: () => false, lastWake }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  assert.deepEqual(commits(asks).map(({ at, follows }) => [at, follows]), [[INTERVAL, 0], [2 * INTERVAL, 0], [3 * INTERVAL, 0]]);
});

test('a receiver of a member never woken whose commit the board refuses while it still holds no last wake waits an interval before it looks again', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude, timeout: 2500 }, { unread: [messageSaying('never committed')], commit: () => false }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  assert.deepEqual(commits(asks).map(({ at, follows }) => [at, follows]), [[0, undefined], [INTERVAL, undefined], [2 * INTERVAL, undefined]]);
});

test('a wake each of whose messages the board holds read once it is committed hands nothing over, and the receiver goes on waiting', async () => {
  const message = messageSaying('read by its session as this receiver took it');
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude, timeout: 2000 }, { unread: [message], facts: () => ({ delivered: 'then', read: 'later' }) }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  assert.deepEqual(commits(asks).map(({ ids: held }) => held), [ids(message)]);
});

test('a receiver leaves out of its wake a message whose read the board holds once the wake is committed, and hands the rest', async () => {
  const [readMeanwhile, next] = [messageSaying('read by its session as this receiver took it'), messageSaying('next')];
  const facts = (ask) => (ask.id.equals(readMeanwhile.id) ? { delivered: 'then', read: 'later' } : { delivered: 'then' });
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [readMeanwhile, next], facts }, asks);
  assert.deepEqual([outcome.handedOver, outcome.ended, outcome.exit.text], [ids(next), 'handed-over', wakeText([frameFor(next)], 0)]);
  assert.deepEqual(commits(asks).map(({ ids: held }) => held), [ids(readMeanwhile, next)]);
});

test('a receiver whose wake cannot be committed hands nothing over, and ends by the failure', async () => {
  const asks = [];
  await assert.rejects(walked({ harness: HARNESS_ROWS.codex }, { unread: [messageSaying('one'), messageSaying('two')], commit: () => { throw new Error('disk full'); } }, asks), /disk full/);
  assert.deepEqual(asks.filter(({ ask }) => ask === ASKS.run || ask === ASKS.facts), []);
});

test('a receiver whose board fails once its wake is committed still makes the wake, so nothing committed is stranded', async () => {
  const unread = [messageSaying('one'), messageSaying('two')];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread, facts: () => { throw new BoardRefusal('no-board', 'the board went away'); } });
  assert.deepEqual([outcome.handedOver, outcome.exit.text], [ids(...unread), wakeText(unread.map((message) => frameFor(message)), 0)]);
});

test("a fault in the receiver's own code while it asks after a committed wake's reads is not taken for the board's failure", async () => {
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('one')], facts: () => { throw new TypeError('a fault in the code'); } }), TypeError);
});

test('a receiver arms itself, and keeps its heartbeat, before it waits for anything, writes nothing while it gathers a wake, and commits the wake before it makes it', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.pi }, { unread: [messageSaying('hi')] }, asks);
  assert.deepEqual(boardAsks(asks), ['arm', 'last-wake', 'heartbeat', 'next', 'next', 'count', 'commit', 'facts', 'heartbeat']);
});

test('a receiver whose session has ended before it arms does not arm, so it retires no one', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('hi')], process: () => ({ stopped: false, sessionEnded: true }) }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'session-ended' });
  assert.deepEqual(boardAsks(asks), []);
});

test('a command row hands the unread messages over in one wake, committed for its session before it runs the command, and goes on until its timeout', async () => {
  const [first, second] = [messageSaying('one'), messageSaying('two')];
  const codexSession = SessionId.parse('codex-thread');
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, session: codexSession, timeout: 1000 }, { unread: [first, second] }, asks);
  assert.deepEqual(outcome, { handedOver: ids(first, second), failed: [], ended: 'timeout' });
  const handing = asks.filter(({ ask }) => ask === ASKS.commit || ask === ASKS.run);
  assert.deepEqual(handing.map(({ ask, session: to, ids: held, argv }) => (ask === ASKS.commit ? [ask, to, held] : [ask, argv])), [
    [ASKS.commit, codexSession, ids(first, second)],
    [ASKS.run, ['codex', 'queue', '--thread', 'codex-thread', '--message', wakeText([frameFor(first), frameFor(second)], 0)]],
  ]);
});

test('a wake whose command does not exit 0 is reported failed for each message it held, is not tried on that session again, and the receiver goes on to what comes next', async () => {
  const [stuck, next] = [messageSaying('one'), messageSaying('two')];
  const unread = [stuck];
  const run = ({ argv }) => {
    if (argv.at(-1) !== wakeText([frameFor(stuck)], 0)) return { status: 0 };
    unread.push(next);
    return { status: 'E2BIG' };
  };
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, timeout: 5000 }, { unread, run }, asks);
  assert.deepEqual(outcome, { handedOver: ids(next), failed: [{ id: stuck.id.toString(), status: 'E2BIG' }], ended: 'timeout' });
  assert.deepEqual(commits(asks).map(({ ids: held }) => held), [ids(stuck), ids(next)]);
});

test("a message larger than its row carries is handed over bounded, within the row's limit", async () => {
  const big = messageSaying('x'.repeat(300_000));
  const asks = [];
  await walked({ harness: HARNESS_ROWS.codex, timeout: 10 }, { unread: [big] }, asks);
  const ran = asks.filter(({ ask }) => ask === ASKS.run).map(({ argv }) => argv.at(-1));
  assert.deepEqual(ran, [wakeText([frameFor(big, wakeRoom(HARNESS_ROWS.codex.maxBytes))], 0)]);
  assert.ok(Buffer.byteLength(ran[0]) <= HARNESS_ROWS.codex.maxBytes);
});

test('a receiver that a newer one displaces while it waits hands nothing over', async () => {
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { armed: (_ask, { looks }) => (looks === 0 ? RECEIVER : NEWER) });
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'newer-receiver' });
});

test('a receiver that a newer one displaces while it gathers a wake commits nothing and hands nothing over', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('gathered'), messageSaying('left for the newer one')], armed: (_ask, { looks }) => (looks < 2 ? RECEIVER : NEWER) }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'newer-receiver' });
  assert.deepEqual(commits(asks), []);
});

test('a receiver whose arming the board no longer holds ends as not armed, not as displaced by a newer one', async () => {
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { armed: (_ask, { looks }) => (looks === 0 ? RECEIVER : undefined) });
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'not-armed' });
});

test('a receiver whose session has ended, or that is asked to stop, while it waits hands nothing over', async () => {
  for (const [ending, ended] of [['sessionEnded', 'session-ended'], ['stopped', 'stopped']]) {
    const process = (_ask, { looks }) => ({ stopped: false, sessionEnded: false, [ending]: looks > 0 });
    const asks = [];
    const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('nobody to see it')], process }, asks);
    assert.deepEqual([outcome, commits(asks)], [{ handedOver: [], failed: [], ended }, []], ending);
  }
});

test("a receiver with nothing unread keeps its heartbeat while it waits, for the board's presence lease and renewed a third of it apart, until its timeout", async () => {
  const presence = 900;
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, presence, timeout: 3 * presence }, {}, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  const [withdrawal, ...kept] = asks.filter(({ ask }) => ask === ASKS.heartbeat).reverse();
  assert.equal(withdrawal.lease, 0);
  const beats = kept.reverse();
  assert.ok(beats.every(({ lease }) => lease === presence), JSON.stringify(beats));
  const gaps = beats.slice(1).map(({ time }, index) => time - beats[index].time);
  assert.ok(beats.length >= 3 * HEARTBEATS_PER_LEASE && gaps.every((gap) => gap === presence / HEARTBEATS_PER_LEASE), JSON.stringify(beats));
});

test('a receiver with nothing unread waits out its whole timeout, and no longer, before it ends', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, timeout: 45_250 }, {}, asks);
  assert.deepEqual([outcome.ended, asks.at(-1).time], ['timeout', 45_250]);
});

test('a receiver given no session is refused before anything is armed', async () => {
  for (const given of [undefined, 'the-session']) {
    const asks = [];
    await assert.rejects(walked({ harness: HARNESS_ROWS.claude, session: given }, {}, asks), refusedAs('bad-record'));
    assert.deepEqual(asks, [], String(given));
  }
});
