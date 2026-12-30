import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { wakeRoom, wakeText } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { ASKS, RENEWALS_PER_LEASE, STANDING_BY_MS } from '../src/receiver/receiver-walk.mjs';
import { BoardId } from '../src/ids.mjs';
import { applyBaseline } from '../src/member-events.mjs';
import { stateOf } from '../src/member-state.mjs';
import { SessionId } from '../src/session-id.mjs';
import { boardAsks, critic, frameFor, HARNESS, INTERVAL, keptRecord, messageSaying, NEWER, PRESENCE_MS, presenceWith, RECEIVER, recorded, recordedKinds, session, walked } from './support/values/receiver/walked.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const commits = (asks) => asks.filter(({ ask }) => ask === ASKS.commit);
const ids = (...messages) => messages.map(({ id }) => id.toString());
/** Where a walk's time, which starts at 0, lies since the epoch, as a member's record holds a time. */
const SINCE_EPOCH = 1_700_000_000_000;
/** The receiver armed before the one a case walks. */
const EARLIER = BoardId.parse('01JDQ0000000000000000R0000');
/** A session that ends at the receiver's first look, and the receiver's process, which is asked to stop then where `stoppedToo`. */
const endingAtTheFirstLook = ({ stoppedToo = false } = {}) => (_ask, { looks }) => ({ stopped: stoppedToo && looks > 0, sessionEnded: looks > 0 });

test('a receiver given no time left ends at its timeout without arming, waking nothing', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude, timeout: 0 }, { unread: [messageSaying('hi')] }, asks);
  assert.deepEqual([outcome.ended, outcome.handedOver], ['timeout', []]);
  assert.deepEqual(asks.filter(({ ask }) => [ASKS.armed, ASKS.record, ASKS.run, ASKS.commit].includes(ask)), [], 'it asked nothing that arms it or wakes the session');
});

/** What a receiver's time limit can come before, by what it is given: any step of its own, and the reading of its harness process. */
const LIMIT_COMES_BEFORE = {
  'it starts': { timeout: 0 },
  'its harness process is read': { timeout: 50, harnessProcess: (_ask, seen) => { seen.time += 100; return HARNESS; } },
};
for (const [step, { timeout, harnessProcess = () => HARNESS }] of Object.entries(LIMIT_COMES_BEFORE)) {
  test(`a receiver whose time limit comes before ${step} ends as the board's own answer says: refused where the board was never reached, and at its timeout where it was`, async () => {
    const unreached = () => { throw new BoardRefusal('no-board', 'cannot be reached'); };
    for (const runStart of [undefined, { keptForItsHolder: true }]) {
      const input = { harness: HARNESS_ROWS.agy, runStart, timeout };
      await assert.rejects(walked(input, { harnessProcess, presence: unreached, armed: unreached }), refusedAs('no-board'), JSON.stringify(runStart));
      const { ended, handedOver } = await walked(input, { harnessProcess });
      assert.deepEqual([ended, handedOver], ['timeout', []]);
    }
  });
}

test('CAP1 an exit row commits one wake handing each unread message to its session, hands them over in it, oldest first, settles nothing, and ends', async () => {
  const [message, later] = [messageSaying('ready'), messageSaying('later')];
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [message, later] }, asks);
  assert.deepEqual(outcome, { handedOver: ids(message, later), failed: [], ended: 'handed-over', exit: { stream: 'stderr', status: 2, text: wakeText([frameFor(message), frameFor(later)], 0) } });
  assert.deepEqual(commits(asks).map(({ session: to, ids: held }) => [to, held]), [[session, ids(message, later)]]);
});

test('a receiver starting a new run arms itself, recording its arming, before it starts the run, and starts it before it waits for anything', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.claude, runStart: { keptForItsHolder: false } }, { unread: [messageSaying('hi')] }, asks);
  assert.deepEqual(boardAsks(asks), ['record', 'start-run', 'last-wake', 'next', 'next', 'count', 'commit', 'facts', 'record']);
  assert.deepEqual([recorded(asks)[0].kind, recorded(asks)[0].waiter, asks.find(({ ask }) => ask === ASKS.startRun).session], ['waiter-armed', RECEIVER, session]);
});

test('a receiver starts its run kept for the harness process it runs under where its row says the run is the process, and its wake names that process as the run\'s holder there alone', async () => {
  for (const keptForItsHolder of [false, true]) {
    const asks = [];
    await walked({ harness: HARNESS_ROWS.agy, runStart: { keptForItsHolder } }, { unread: [messageSaying('hi')], harnessProcess: () => HARNESS }, asks);
    const { holder, keptForItsHolder: kept } = asks.find(({ ask }) => ask === ASKS.startRun);
    assert.deepEqual([holder, kept, commits(asks)[0].holder], [HARNESS, keptForItsHolder, keptForItsHolder ? HARNESS : undefined]);
  }
});

test('a receiver whose run is kept for its harness process asks after, commits to and releases from the run as that process holds it, its renewal included', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.agy, runStart: { keptForItsHolder: true } }, { unread: [messageSaying('hi')], harnessProcess: () => HARNESS }, asks);
  const ofTheRun = asks.filter(({ ask }) => [ASKS.next, ASKS.count, ASKS.commit].includes(ask));
  assert.deepEqual(ofTheRun.map(({ ask, holder }) => [ask, holder]), ofTheRun.map(({ ask }) => [ask, HARNESS]));
  const renewing = [];
  await walked({ harness: { ...HARNESS_ROWS.claude, longestWait: 0 }, runStart: { keptForItsHolder: true } }, { unread: [], harnessProcess: () => HARNESS }, renewing);
  assert.deepEqual(commits(renewing).map(({ ids: held, holder }) => [held, holder]), [[[], HARNESS]]);  const releasing = [];
  await walked({ harness: HARNESS_ROWS.codex, runStart: { keptForItsHolder: true }, timeout: 10 }, { unread: [messageSaying('hi')], run: () => ({ status: 1 }), harnessProcess: () => HARNESS }, releasing);
  assert.deepEqual(releasing.filter(({ ask }) => ask === ASKS.release).map(({ holder }) => holder), [HARNESS]);
});

test('a receiver whose session keeps its run starts none', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.codex, timeout: 10 }, { unread: [messageSaying('hi')] }, asks);
  assert.equal(asks.some(({ ask }) => ask === ASKS.startRun), false);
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

test('a wake each of whose messages the board holds read once it is committed hands nothing over, and the receiver goes on waiting', async () => {
  const message = messageSaying('read by its session as this receiver took it');
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude, timeout: 2000 }, { unread: [message], facts: () => ({ delivered: 'then', read: 'later' }) }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  assert.deepEqual(commits(asks).map(({ ids: held }) => held), [ids(message)]);
});

test('a receiver whose board cannot tell how many messages wait, as while its views are made again, commits nothing then, and hands the message over once the board can', async () => {
  const message = messageSaying('found as the views were set aside');
  const asks = [];
  let counts = 0;
  const count = () => {
    counts += 1;
    return counts === 1 ? undefined : 1;
  };
  const { handedOver, ended } = await walked({ harness: HARNESS_ROWS.claude }, { unread: [message], count }, asks);
  assert.deepEqual([handedOver, ended], [ids(message), 'handed-over']);
  assert.deepEqual(asks.map(({ ask }) => ask).filter((ask) => [ASKS.count, ASKS.commit].includes(ask)), [ASKS.count, ASKS.count, ASKS.commit]);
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

test('a receiver arms itself by recording its arming before it waits for anything, writes nothing while it gathers a wake, and commits the wake before it makes it', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.pi }, { unread: [messageSaying('hi')] }, asks);
  assert.deepEqual(boardAsks(asks), ['record', 'last-wake', 'next', 'next', 'count', 'commit', 'facts', 'record']);
});

test("a receiver's first write is its arming: itself as the member's waiter for its session, in place of the receiver armed before it, with the harness process it serves and a lease of the board's presence lease", async () => {
  let armed = EARLIER;
  const record = ({ event }) => {
    if (event.kind === 'waiter-armed') armed = event.waiter;
  };
  const asks = [];
  await walked({ harness: HARNESS_ROWS.codex, timeout: 1000 }, { armed: () => armed, record }, asks);
  assert.deepEqual(recorded(asks)[0], { kind: 'waiter-armed', session, waiter: RECEIVER, at: 0, until: PRESENCE_MS, harness: HARNESS, replaces: EARLIER, time: 0 });
  assert.equal(asks.findIndex(({ ask }) => ask === ASKS.harnessProcess) < asks.findIndex(({ ask }) => ask === ASKS.record), true, 'the harness process is read before the arming');
});

test('a receiver whose row keeps its run for its harness process, and which cannot read that process, as when it is quitting or killed, ends as harness-process-unknown, arming nothing, starting no run and committing no wake', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.agy, runStart: { keptForItsHolder: true } }, { unread: [messageSaying('hi')], harnessProcess: () => undefined }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'harness-process-unknown' });
  assert.deepEqual(asks.filter(({ ask }) => [ASKS.record, ASKS.startRun, ASKS.next, ASKS.commit].includes(ask)), []);
});

test('a receiver whose harness process cannot be read records its arming naming no harness process', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.codex, timeout: 1000 }, { harnessProcess: () => undefined }, asks);
  assert.deepEqual([recorded(asks)[0].waiter, recorded(asks)[0].harness], [RECEIVER, undefined]);
});

test('a receiver whose session ends records its harness process ended, naming the process its arming recorded, then its waiter ended', async () => {
  const harnesses = [HARNESS, { ...HARNESS, pid: HARNESS.pid + 1 }];
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { process: endingAtTheFirstLook(), harnessProcess: () => harnesses.shift() }, asks);
  assert.equal(outcome.ended, 'session-ended');
  assert.deepEqual(recorded(asks).slice(1).map(({ kind, harness, waiter }) => [kind, harness, waiter]), [['harness-ended', HARNESS, RECEIVER], ['waiter-ended', undefined, RECEIVER]]);
});

test('a receiver whose harness process cannot be read records its harness ended when its session ends, so the member reads offline', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { process: endingAtTheFirstLook(), harnessProcess: () => undefined }, asks);
  assert.equal(outcome.ended, 'session-ended');
  const events = recorded(asks);
  assert.deepEqual(events.map(({ kind }) => kind), ['waiter-armed', 'harness-ended', 'waiter-ended']);
  const onTheBoard = ({ time: _time, at, until, ...event }) => ({ ...event, at: SINCE_EPOCH + at, ...(until === undefined ? {} : { until: SINCE_EPOCH + until }) });
  const record = events.reduce((applied, event) => applyBaseline(applied, onTheBoard(event)), undefined);
  assert.equal(stateOf(record, { now: SINCE_EPOCH + events.at(-1).at, harnessLives: 'unknown' }).state, 'offline');
});

test('a receiver asked to stop in the same wait as its session ends records its harness process ended, as its session has ended whatever it saw first', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { process: endingAtTheFirstLook({ stoppedToo: true }) }, asks);
  assert.equal(outcome.ended, 'stopped');
  assert.deepEqual(recordedKinds(asks), ['waiter-armed', 'harness-ended', 'waiter-ended']);
});

test('a receiver ended by a thrown error once its session has ended records its harness process ended and its waiter ended, and throws its error', async () => {
  const broken = new BoardRefusal('unreachable', 'the board went away');
  const asks = [];
  let committing = false;
  const endsAsTheWakeIsCommitted = () => ({ stopped: false, sessionEnded: committing });
  const commit = () => {
    committing = true;
    throw broken;
  };
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('hi')], process: endsAsTheWakeIsCommitted, commit }, asks), (error) => error === broken);
  assert.deepEqual(recordedKinds(asks), ['waiter-armed', 'harness-ended', 'waiter-ended']);
});

test('a receiver whose end cannot be recorded throws the error that ended it, not the failed write', async () => {
  const broken = new BoardRefusal('unreachable', 'the board went away');
  const record = ({ event }) => {
    if (event.kind === 'waiter-ended') throw new Error('the end could not be written');
  };
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('hi')], record, commit: () => { throw broken; } }), (error) => error === broken);
});

test('a receiver whose session has ended before it arms does not arm, so it retires no one', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('hi')], process: () => ({ stopped: false, sessionEnded: true }) }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'session-ended' });
  assert.deepEqual(boardAsks(asks), []);
});

test("a receiver started at its session's turn end arms nothing and hands nothing over where a receiver is attached for that session, keeping the receiver it has", async () => {
  const asks = [];
  const presentHere = () => presenceWith({ present: true, receiverAttached: true, session: session.toString(), harness: HARNESS, receiver: EARLIER });
  const outcome = await walked({ harness: HARNESS_ROWS.pi, atTurnEnd: true }, { unread: [messageSaying('hi')], presence: presentHere }, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'not-needed' });
  assert.deepEqual(asks.filter(({ ask }) => [ASKS.record, ASKS.next, ASKS.commit].includes(ask)), [], 'it neither armed nor looked');
});

test("a receiver started at its session's turn end arms and wakes the session where its member is not present, as after a wake the session never took up", async () => {
  const message = messageSaying('hi');
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.pi, atTurnEnd: true }, { unread: [message], presence: () => presenceWith({ session: session.toString(), harness: HARNESS }) }, asks);
  assert.deepEqual([outcome.ended, outcome.handedOver], ['handed-over', ids(message)]);
  assert.equal(recordedKinds(asks)[0], 'waiter-armed');
});

test("a receiver started at its session's turn end arms and wakes the session where that session is in a turn with no receiver attached", async () => {
  const message = messageSaying('hi');
  const inATurnWithNoneAttached = () => presenceWith({ present: true, receiverAttached: false, session: session.toString(), harness: HARNESS, receiver: EARLIER });
  const outcome = await walked({ harness: HARNESS_ROWS.pi, atTurnEnd: true }, { unread: [message], presence: inATurnWithNoneAttached });
  assert.deepEqual([outcome.ended, outcome.handedOver], ['handed-over', ids(message)]);
});

test("a receiver started at its session's turn end arms in place of the receiver its look at presence found, so one armed after that look stays armed, and the receiver ends displaced by it", async () => {
  const kept = keptRecord();
  kept.arm({ kind: 'waiter-armed', session, waiter: EARLIER, at: 0, until: 1, harness: HARNESS });
  const presenceThenANewerArming = () => {
    const looked = presenceWith({ session: session.toString(), harness: HARNESS, receiver: EARLIER });
    kept.arm({ kind: 'waiter-armed', session, waiter: NEWER, replaces: EARLIER, at: 0, until: 60_000, harness: HARNESS });
    return looked;
  };
  const outcome = await walked({ harness: HARNESS_ROWS.pi, atTurnEnd: true }, { unread: [messageSaying('hi')], presence: presenceThenANewerArming, armed: kept.armed, record: kept.record });
  assert.deepEqual([outcome.ended, outcome.handedOver, kept.armed().toString()], ['newer-receiver', [], NEWER.toString()]);
});

test("a receiver not started at a turn's end arms whoever is present, and asks nothing of presence", async () => {
  const asks = [];
  const presentHere = () => presenceWith({ present: true, receiverAttached: true, session: session.toString(), harness: HARNESS, receiver: EARLIER });
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('hi')], presence: presentHere }, asks);
  assert.equal(outcome.ended, 'handed-over');
  assert.deepEqual(asks.filter(({ ask }) => ask === ASKS.presence), []);
});

test('CAP1 a command row hands the unread messages over in one wake, committed for its session before it runs the command, and goes on until its timeout', async () => {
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

test('a wake whose command does not exit 0 is reported failed for each message it held, released from the run, and handed again at the next look the interval allows, with what came meanwhile', async () => {
  const [failedOnce, next] = [messageSaying('one'), messageSaying('two')];
  const unread = [failedOnce];
  const ran = [];
  const run = ({ argv }) => {
    ran.push(argv.at(-1));
    if (ran.length > 1) return { status: 0 };
    unread.push(next);
    return { status: 1 };
  };
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, timeout: 5000 }, { unread, run }, asks);
  assert.deepEqual(outcome, { handedOver: ids(failedOnce, next), failed: [{ id: failedOnce.id.toString(), status: 1 }], ended: 'timeout' });
  assert.deepEqual(ran, [wakeText([frameFor(failedOnce)], 0), wakeText([frameFor(failedOnce), frameFor(next)], 0)]);
  assert.deepEqual(asks.filter(({ ask }) => ask === ASKS.release).map(({ session: from, ids: released }) => [from, released]), [[session, ids(failedOnce)]]);
  const [firstCommit, secondCommit] = commits(asks);
  assert.ok(secondCommit.at - firstCommit.at >= INTERVAL, JSON.stringify(commits(asks)));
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

test("a receiver with nothing unread renews its waiter lease while it waits, for the board's presence lease and a third of it apart from its arming, until its timeout", async () => {
  const presence = 900;
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, presence, timeout: 3 * presence }, {}, asks);
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  const written = recorded(asks);
  assert.deepEqual([written[0].kind, written.at(-1).kind], ['waiter-armed', 'waiter-ended']);
  const leases = written.slice(0, -1);
  assert.ok(leases.slice(1).every(({ kind }) => kind === 'renewed') && leases.every(({ at, until }) => until - at === presence), JSON.stringify(written));
  const gaps = leases.slice(1).map(({ at }, index) => at - leases[index].at);
  assert.ok(leases.length >= 3 * RENEWALS_PER_LEASE && gaps.every((gap) => gap === presence / RENEWALS_PER_LEASE), JSON.stringify(written));
});

test("a receiver's timeout counts from its start, so what its arming takes is taken from its wait, and one whose arming takes it all looks for nothing", async () => {
  const armingFor = async (ms) => {
    const asks = [];
    const outcome = await walked({ harness: HARNESS_ROWS.codex, timeout: 2000 }, { record: ({ event }, seen) => { if (event.kind === 'waiter-armed') seen.time += ms; } }, asks);
    return [outcome.ended, asks.at(-1).time, asks.some(({ ask }) => ask === ASKS.next)];
  };
  assert.deepEqual(await armingFor(1500), ['timeout', 2000, true]);
  assert.deepEqual(await armingFor(2500), ['timeout', 2500, false]);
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

test('a receiver tells whoever started it that it serves once, after it is armed and before its first look', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.codex, timeout: 1000 }, {}, asks);
  const kinds = asks.map(({ ask }) => ask);
  assert.equal(kinds.filter((kind) => kind === ASKS.serving).length, 1);
  assert.ok(kinds.indexOf(ASKS.record) < kinds.indexOf(ASKS.serving) && kinds.indexOf(ASKS.serving) < kinds.indexOf(ASKS.next), kinds.join(' '));
  assert.equal(recorded(asks).at(0).kind, 'waiter-armed');
});

test('a receiver that does not arm, as where its session has already ended, never tells whoever started it that it serves', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, timeout: 1000 }, { process: () => ({ stopped: false, sessionEnded: true }) }, asks);
  assert.deepEqual([outcome.ended, asks.filter(({ ask }) => ask === ASKS.serving)], ['session-ended', []]);
});

test("a receiver asks for its member's kept reads once armed and after each renewal of its waiter lease, each ask ending by the lease's next renewal, and not as it ends", async () => {
  const presence = 900;
  const asks = [];
  await walked({ harness: HARNESS_ROWS.codex, presence, timeout: presence }, {}, asks);
  const writesAndAsks = asks.filter(({ ask }) => ask === ASKS.record || ask === ASKS.keptReads).map(({ ask, event, until, time }) => (ask === ASKS.record ? event.kind : { until: until - time }));
  const renewals = writesAndAsks.filter((kind) => kind === 'renewed').length;
  assert.ok(renewals > 0);
  const askedUntilTheRenewal = { until: presence / RENEWALS_PER_LEASE };
  assert.deepEqual(writesAndAsks, ['waiter-armed', askedUntilTheRenewal, ...Array(renewals).fill(['renewed', askedUntilTheRenewal]).flat(), 'waiter-ended']);
});

test("a receiver's ask for its member's kept reads ends by the receiver's own end, where that comes before the lease's next renewal", async () => {
  const untilOf = async (input) => {
    const asks = [];
    await walked(input, {}, asks);
    return asks.filter(({ ask }) => ask === ASKS.keptReads).map(({ until }) => until);
  };
  assert.deepEqual(await untilOf({ harness: HARNESS_ROWS.codex, timeout: 3000 }), [3000]);
  assert.deepEqual(await untilOf({ harness: { ...HARNESS_ROWS.claude, longestWait: 4000 } }), [4000]);
});

const OTHER = 'another-session';
const agyReceiver = { harness: HARNESS_ROWS.agy, runStart: { keptForItsHolder: true } };
/** What the member's record holds while another conversation of the same process serves the member. */
const servedByAnother = (more = {}) => presenceWith({ present: true, receiverAttached: true, receiver: NEWER, session: OTHER, harness: HARNESS, servedUntil: Infinity, ...more });
/** What the board holds of the process's conversations, each prompted once, in this order. */
const promptedInOrder = (...prompted) => ({ prompted: prompted.map(String), holding: [] });

test('A17c a receiver of an agy conversation that another of its process serves the member before stands by, writing nothing and handing nothing over, until its conversation is prompted or the other has left, and then arms in its place and serves', async () => {
  const from = 3 * STANDING_BY_MS;
  for (const [why, then] of Object.entries({
    'its conversation is prompted': { conversations: (_ask, { time }) => (time < from ? promptedInOrder(session, OTHER) : promptedInOrder(OTHER, session)) },
    'the other has left': { conversations: () => promptedInOrder(session, OTHER), says: (_ask, { time }) => (time < from ? undefined : 'gone') },
  })) {
    const asks = [];
    const message = messageSaying('for whoever serves');
    const outcome = await walked(agyReceiver, { unread: [message], presence: () => servedByAnother(), ...then }, asks);
    assert.deepEqual([outcome.ended, outcome.handedOver], ['handed-over', ids(message)], why);
    const standingBy = asks.filter(({ time }) => time < from);
    assert.deepEqual([...new Set(standingBy.map(({ ask }) => ask))].sort(), [ASKS.attached, ASKS.conversations, ASKS.harnessProcess, ASKS.presence, ASKS.process, ASKS.says, ASKS.wait].sort(), why);
    assert.ok(standingBy.filter(({ ask }) => ask === ASKS.conversations).every(({ holder }) => holder === HARNESS), why);
    const [arming] = recorded(asks);
    assert.deepEqual([arming.kind, arming.time, arming.replaces], ['waiter-armed', from, NEWER], why);
  }
});

test('a receiver whose place another conversation of its process takes stands by from then on, does not end, and serves again once that one has left', async () => {
  const [taken, back] = [2_000, 10_000];
  const armed = (_ask, { time }) => (time < taken || time >= back ? RECEIVER : NEWER);
  const presence = (_ask, { time }) => (time < taken ? presenceWith() : servedByAnother());
  const message = { ...messageSaying('late'), arrivesAt: 5_000 };
  const asks = [];
  const outcome = await walked(agyReceiver, { unread: [message], armed, presence, conversations: () => promptedInOrder(session, OTHER), says: (_ask, { time }) => (time < back ? undefined : 'gone') }, asks);
  assert.deepEqual([outcome.ended, outcome.handedOver], ['handed-over', ids(message)]);
  assert.deepEqual(recorded(asks).filter(({ kind }) => kind === 'waiter-armed').map(({ time }) => time >= back), [false, true]);
  assert.ok(asks.filter(({ ask }) => ask === ASKS.commit).every(({ time }) => time >= back));
});

test('a receiver standing by looks again each time a waiter lease is renewed while the conversation that serves has had no receiver for a presence lease, asking its harness about its turn only then', async () => {
  const asks = [];
  await walked({ ...agyReceiver, timeout: 2 * PRESENCE_MS }, { presence: () => servedByAnother({ receiverAttached: false, servedUntil: 0 }), conversations: () => promptedInOrder(session, OTHER), says: ({ ofItsTurn }) => (ofItsTurn ? 'running' : undefined) }, asks);
  const looks = asks.filter(({ ask }) => ask === ASKS.says);
  const ofItsTurn = looks.filter((look) => look.ofItsTurn);
  assert.deepEqual([looks.length - ofItsTurn.length, ofItsTurn.map(({ time }) => time)], [PRESENCE_MS / STANDING_BY_MS, [1, 4 / 3, 5 / 3, 2].map((leases) => leases * PRESENCE_MS)]);
});

test('a receiver standing by waits out a board it cannot reach, where one that starts or serves then ends by its refusal', async () => {
  const unreachable = () => { throw new BoardRefusal('no-board', 'the server cannot be reached'); };
  const [out, back] = [5_000, 200_000];
  const away = (answer) => (ask, seen) => (seen.time >= out && seen.time < back ? unreachable() : answer(ask, seen));
  const waiting = { conversations: away(() => promptedInOrder(session, OTHER)), says: (_ask, { time }) => (time < back ? undefined : 'gone') };
  const message = messageSaying('once the board is back');
  const outcome = await walked(agyReceiver, { unread: [message], presence: away(() => servedByAnother()), ...waiting });
  assert.deepEqual([outcome.ended, outcome.handedOver], ['handed-over', ids(message)]);
  await assert.rejects(walked(agyReceiver, { presence: unreachable }), refusedAs('no-board'));
  await assert.rejects(walked(agyReceiver, { armed: away(() => RECEIVER) }), refusedAs('no-board'));
  await assert.rejects(walked(agyReceiver, { presence: (_ask, { time }) => { if (time > 0) throw new BoardRefusal('not-granted', 'the member was revoked'); return servedByAnother(); } }), refusedAs('not-granted'));
});

test('a receiver whose first look at what others of its process hold fails records its waiter ended, and throws its error', async () => {
  const asks = [];
  await assert.rejects(walked(agyReceiver, { conversations: () => { throw new BoardRefusal('board-failed', 'the record cannot be read'); } }, asks), refusedAs('board-failed'));
  assert.deepEqual(recordedKinds(asks), ['waiter-armed', 'waiter-ended']);
});

test('a receiver that serves takes back what another conversation of its process was handed once that one has left, as it arms and at each renewal, and hands it over itself', async () => {
  const conversations = () => ({ prompted: [], holding: [{ session: OTHER, since: 0 }, { session: session.toString(), since: 0 }] });
  for (const [leftAt, takenBackAt] of [[0, 0], [12_000, 2 * PRESENCE_MS / RENEWALS_PER_LEASE]]) {
    const message = messageSaying('handed to the other');
    const unread = [];
    const startRun = (ask) => { if (ask.session.toString() === OTHER) unread.push(message); };
    const asks = [];
    const outcome = await walked(agyReceiver, { unread, conversations, startRun, says: (_ask, { time }) => (time < leftAt ? undefined : 'gone') }, asks);
    assert.deepEqual(outcome.handedOver, ids(message));
    const [ofTheOther] = asks.filter(({ ask, session: of }) => ask === ASKS.startRun && of.toString() === OTHER);
    assert.deepEqual([ofTheOther.time, ofTheOther.holder, ofTheOther.keptForItsHolder], [takenBackAt, HARNESS, false]);
    assert.deepEqual([...new Set(asks.filter(({ ask }) => ask === ASKS.says).map(({ session: of }) => of))], [OTHER]);
  }
});

test('a receiver standing by ends at its timeout, once it is stopped or its session has ended, and once a newer receiver of its own conversation or of another process is armed', async () => {
  const waiting = { presence: () => servedByAnother(), conversations: () => promptedInOrder(session, OTHER) };
  const at = (moment, before, after) => (_ask, { time }) => (time < moment ? before : after);
  const ending = {
    timeout: [{ timeout: 4_100 }, waiting],
    stopped: [{}, { ...waiting, process: at(1_000, { stopped: false, sessionEnded: false }, { stopped: true, sessionEnded: false }) }],
    'session-ended': [{}, { ...waiting, process: at(1_000, { stopped: false, sessionEnded: false }, { stopped: false, sessionEnded: true }) }],
    'newer-receiver': [{}, { ...waiting, presence: at(1_000, servedByAnother(), presenceWith({ present: true, receiverAttached: true, receiver: NEWER, session: session.toString(), harness: HARNESS })) }],
    'not-armed': [{}, { ...waiting, presence: at(1_000, servedByAnother(), presenceWith()) }],
  };
  for (const [ended, [input, observations]] of Object.entries(ending)) {
    const asks = [];
    assert.deepEqual(await walked({ ...agyReceiver, ...input }, observations, asks), { handedOver: [], failed: [], ended });
    assert.deepEqual(recorded(asks), [], ended);
  }
  const waited = [];
  await walked({ ...agyReceiver, timeout: 4_100 }, waiting, waited);
  assert.equal(waited.at(-1).time, 4_100, 'at its timeout and not at its next look');
  const ofAnotherProcess = at(1_000, servedByAnother(), servedByAnother({ harness: { ...HARNESS, pid: HARNESS.pid + 1 } }));
  assert.equal((await walked(agyReceiver, { ...waiting, presence: ofAnotherProcess })).ended, 'newer-receiver');
});

test('a receiver whose row keeps no run for its process asks after no other conversation, and ends once a newer receiver is armed', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { armed: (_ask, { looks }) => (looks > 0 ? NEWER : RECEIVER), conversations: () => promptedInOrder(session, OTHER), presence: () => servedByAnother() }, asks);
  assert.equal(outcome.ended, 'newer-receiver');
  assert.equal(asks.some(({ ask }) => [ASKS.conversations, ASKS.says].includes(ask)), false);
});

test('ATTACH2 a receiver emits ASKS.attached once after its first whyItMustEnd passes and before its first ASKS.next', async () => {
  const asks = [];
  const message = messageSaying('hello');
  const outcome = await walked(agyReceiver, { unread: [message] }, asks);
  assert.deepEqual(outcome.handedOver, ids(message));
  const attached = asks.filter(({ ask }) => ask === ASKS.attached);
  assert.deepEqual(attached.map(({ receiver }) => receiver), [RECEIVER]);
  const attachedIndex = asks.findIndex(({ ask }) => ask === ASKS.attached);
  const firstArmedIndex = asks.findIndex(({ ask }) => ask === ASKS.armed);
  const firstNextIndex = asks.findIndex(({ ask }) => ask === ASKS.next);
  assert.ok(firstArmedIndex >= 0 && firstArmedIndex < attachedIndex && attachedIndex < firstNextIndex, 'attached runs after first armed check and before first next look');
});

test('ATTACH2 a receiver standing by with a reached board emits ASKS.attached once, and not a second time when it later takes over', async () => {
  const from = 2 * STANDING_BY_MS;
  const asks = [];
  const message = messageSaying('after standby');
  const outcome = await walked(agyReceiver, {
    unread: [message],
    presence: () => servedByAnother(),
    conversations: (_ask, { time }) => (time < from ? promptedInOrder(session, OTHER) : promptedInOrder(OTHER, session)),
  }, asks);
  assert.deepEqual([outcome.ended, outcome.handedOver], ['handed-over', ids(message)]);
  const attached = asks.filter(({ ask }) => ask === ASKS.attached);
  assert.deepEqual(attached.map(({ receiver, time }) => ({ receiver, time })), [{ receiver: RECEIVER, time: 0 }]);
});

test('ATTACH2 a displaced receiver emits no ASKS.attached even if placeOnceReached meets no-board on the next iteration', async () => {
  const asks = [];
  let presenceCalls = 0;
  const outcome = await walked(agyReceiver, {
    armed: () => NEWER,
    presence: () => {
      presenceCalls += 1;
      if (presenceCalls === 1) return presenceWith();
      if (presenceCalls === 2) throw new BoardRefusal('no-board', 'transiently unreachable');
      return presenceWith({ present: true, receiverAttached: true, receiver: NEWER, session: session.toString(), harness: HARNESS });
    },
  }, asks);
  assert.equal(outcome.ended, 'newer-receiver');
  assert.deepEqual(asks.filter(({ ask }) => ask === ASKS.attached), []);
});

test('ATTACH2 a receiver that never serves emits no ASKS.attached (harness-process-unknown, not-needed, timeout <= 0, pre-arming stopped)', async () => {
  const cases = [
    ['harness-process-unknown', agyReceiver, { harnessProcess: () => undefined }],
    ['not-needed', { harness: HARNESS_ROWS.pi, atTurnEnd: true }, { presence: () => presenceWith({ present: true, receiverAttached: true, receiver: NEWER, session: session.toString(), harness: HARNESS }) }],
    ['timeout', { ...agyReceiver, timeout: 0 }, {}],
    ['stopped', agyReceiver, { process: () => ({ stopped: true, sessionEnded: false }) }],
  ];
  for (const [ended, input, observations] of cases) {
    const asks = [];
    const outcome = await walked(input, observations, asks);
    assert.equal(outcome.ended, ended, ended);
    assert.deepEqual(asks.filter(({ ask }) => ask === ASKS.attached), [], ended);
  }
});
