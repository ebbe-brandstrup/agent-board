import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runSingleCommand } from '../src/command.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { RECEIVE } from '../src/receiver/commands.mjs';
import { framed, RENEWAL_NOTE, wakeRoom, wakeText } from '../src/receiver/frame.mjs';
import { handOverCommand, HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { endedUnheard } from '../src/receiver/unheard.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { GIVEN_UP } from '../src/receiver/read-step.mjs';
import { SessionId } from '../src/session-id.mjs';
import { finish } from '../src/process-io.mjs';
import { otherWorkFirst, virtualClock } from './support/values/clock.mjs';
import { askBound, eachCallCounted } from './support/values/receiver/walked.mjs';
import { timingOf } from '../src/timing.mjs';
import { timeText } from '../src/time-forms.mjs';
import { keptHeld } from './support/values/receiver/kept-reads.mjs';
import { systemClock } from '../src/system-clock.mjs';

/** When the harness made the event a door is run for, as the door's process started. */
const EVENT_MADE = 1797968924408;

const critic = MemberId.parse('run/critic');
const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: MemberId.parse('run/builder'), thread: id, text, verifiedBy: 'credential' };
};

const SESSION = 'claude-session-1';
/** The Codex process a detached receiver watches, as its hook read it. */
const CODEX_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1765000000.000001' });
const CLAUDE_PROCESS = Object.freeze({ host: 'the-host', pid: 4343, startedAt: '1765000000.000002' });
const CLOCK = virtualClock();
const TIMING = timingOf(undefined, CLOCK);

/**
 * What `board-receive` reaches, around a board in memory whose reads fail with an error that is not
 * a refusal, so none is read, and whose record shows the messages in `handed` handed to the session `SESSION`.
 * The facts of a message in `readByTheCritic` show it read to the critic, its recipient, alone.
 * `effects` replaces the receiver's process effects it names; a command it runs exits 0 unless they
 * say otherwise. Every call of the port and the effects counts against the bound a receiver's walk
 * is answered within (`askBound`). `records` holds each event recorded on the member's record, in
 * order, `released` each release of hand-overs, as `[session, ids]`, and `turns` each turn event
 * recorded, which fails with `turnFailure` where it is given. A look that finds nothing moves the
 * time on by its wait, and the first such look moves it on to `firstEmptyLookEndsAt` at least, as a
 * receiver left waiting for days finds it. `kept` are the ids kept by earlier read steps, `markRead`
 * answers each ask of a read, `commitFailure`, where given, is what committing a wake throws, and
 * `turnNeverAnswered` leaves every turn event's record waiting.
 */
function ioWhoseReadsFail(unread, { prompt, handed = [], event = { session_id: SESSION }, wakeInterval = 1000, wokenAt, readByTheCritic = [], effects = {}, firstEmptyLookEndsAt = 0, turnFailure, env = {}, kept = [], markRead = async () => { throw new Error('disk on fire'); }, commitFailure, turnNeverAnswered = false }) {
  const armed = [];
  const turns = [];
  const wakes = [];
  const records = [];
  const released = [];
  const counted = askBound();
  const recorded = new Set(handed.map((message) => `${SESSION}/${message.id}`));
  let time = 0;
  let emptyLooks = 0;
  const port = {
    markRead,
    facts: async (reader, id) => {
      const read = reader.equals(critic) && readByTheCritic.some((message) => message.id.equals(id));
      return read ? { delivered: timeText(time), read: timeText(time) } : { delivered: timeText(time) };
    },
    armedReceiver: async () => armed.at(-1),
    recordLayer: async (member, { kind, session, at, harness }) => {
      if (turnNeverAnswered) await new Promise(() => {});
      if (turnFailure !== undefined) throw turnFailure;
      turns.push([member.toString(), kind, session.toString(), at, harness]);
    },
    recordBaseline: async (member, event) => {
      records.push(event);
      if (event.kind === 'waiter-armed') armed.push(event.waiter);
    },
    releaseHandOver: async (member, { session, ids }) => {
      released.push([session.toString(), ids]);
      for (const id of ids) recorded.delete(`${session}/${id}`);
    },
    startRun: async (member, session) => {
      for (const key of [...recorded]) if (key.startsWith(`${session}/`)) recorded.delete(key);
    },
    commitWake: async (member, { session, ids, at }) => {
      if (commitFailure !== undefined) throw commitFailure;
      if (ids.some((id) => recorded.has(`${session}/${id}`))) return false;
      for (const id of ids) recorded.add(`${session}/${id}`);
      wakes.push(at);
      return true;
    },
    nextUnread: async (member, { session, timeout, except = [] }) => {
      const next = unread.find(({ id }) => !recorded.has(`${session}/${id}`) && !except.map(String).includes(id.toString()));
      if (next === undefined) {
        time = emptyLooks === 0 ? Math.max(time + timeout, firstEmptyLookEndsAt) : time + timeout;
        emptyLooks += 1;
        await otherWorkFirst();
      }
      return next;
    },
    unreadCount: async (member, session) => unread.filter(({ id }) => !recorded.has(`${session}/${id}`)).length,
    lastWake: async () => wakes.at(-1) ?? wokenAt,
    ownPresence: async () => ({ present: false }),
  };
  const counting = eachCallCounted(port, counted);
  const io = {
    env,
    board: async () => ({ port: counting, wakeInterval, timing: TIMING }),
    eventTime: async () => EVENT_MADE,
    keptReads: async () => keptHeld(kept),
    clock: CLOCK,
    port: async () => counting,
    readStdin: async () => JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, ...event }),
    receiverEffects: () => eachCallCounted({ now: () => time, sleep: async (ms) => { time += ms; await otherWorkFirst(); }, process: () => ({ stopped: false, sessionEnded: false }), harnessProcess: async () => CLAUDE_PROCESS, run: async () => ({ status: 0 }), serving: () => {}, startedApart: false, starterReads: () => true, ...effects }, counted),
  };
  return { io, armed, wakes, records, released, turns };
}

test('a receiver whose read step fails with an error that is not a refusal still arms, hands over only what its session was not handed, and reports the error', async () => {
  const [inPrompt, after] = [messageSaying('in the prompt'), messageSaying('after it')];
  const { io, armed } = ioWhoseReadsFail([inPrompt, after], { prompt: `woken by ${framed(inPrompt, { reader: critic })}`, handed: [inPrompt] });
  const { exitCode, value, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.equal(armed.length, 1);
  assert.deepEqual([exitCode, value.handedOver, value.ended], [2, [after.id.toString()], 'handed-over']);
  assert.deepEqual([value.read, value.queued, value.refused, value.readFailed], [[], [], [], 'disk on fire']);
  assert.ok(stderr.includes(`Message ${after.id} `));
});

test("a receiver records the turn its prompt event starts, claimed by the harness process it serves, and one whose turn event the board fails to record still arms and hands over, reporting why as turnFailed", async () => {
  const waiting = messageSaying('waiting');
  const run = (io) => runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  const recorded = ioWhoseReadsFail([waiting], { prompt: '' });
  const { exitCode, value } = await run(recorded.io);
  assert.deepEqual([exitCode, value.handedOver, value.turnFailed, recorded.turns], [2, [waiting.id.toString()], undefined, [['run/critic', 'turn-started', SESSION, EVENT_MADE, CLAUDE_PROCESS]]]);
  const failing = ioWhoseReadsFail([waiting], { prompt: '', turnFailure: new TypeError('disk on fire') });
  const failed = await run(failing.io);
  assert.deepEqual([failed.exitCode, failing.armed.length, failed.value.handedOver, failed.value.turnFailed], [2, 1, [waiting.id.toString()], 'disk on fire']);
});

test("a receiver started for its session's turn end records no turn, which its harness's door has recorded before it, and arms where its session has no receiver", async () => {
  const waiting = messageSaying('waiting');
  const { io, armed, turns } = ioWhoseReadsFail([waiting], { prompt: '' });
  const { exitCode, value } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'pi', '--session', 'a-pi-session', '--event', 'agent_settled'], io);
  assert.deepEqual([exitCode, value.handedOver, armed.length, turns], [0, [waiting.id.toString()], 1, []]);
});

test("a receiver's wake leaves out a message the board shows its member read, and says how many more wait as the board counts them", async () => {
  const [readMeanwhile, next, tooLarge] = [messageSaying('read as the wake was committed'), messageSaying('next'), messageSaying('x'.repeat(60_000))];
  const { io } = ioWhoseReadsFail([readMeanwhile, next, tooLarge], { prompt: '', readByTheCritic: [readMeanwhile] });
  const { exitCode, value, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([exitCode, value.handedOver, stderr], [2, [next.id.toString()], wakeText([framed(next, { reader: critic, maxBytes: wakeRoom(HARNESS_ROWS.claude.maxBytes) })], 1)]);
});

test("a claude receiver in print mode records its prompt's turn and reads what the prompt carries, and arms and hands over nothing, exiting 0", async () => {
  const [inPrompt, waiting] = [messageSaying('in the prompt'), messageSaying('waiting')];
  const { io, armed, turns } = ioWhoseReadsFail([waiting], { prompt: `woken by ${framed(inPrompt, { reader: critic })}`, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } });
  const { exitCode, value, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([exitCode, value.handedOver, value.ended, stderr, armed.length, turns], [0, [], 'not-armed', undefined, 0, [['run/critic', 'turn-started', SESSION, EVENT_MADE, CLAUDE_PROCESS]]]);
  assert.equal(value.readFailed, 'disk on fire', 'the read of the frame in its prompt was made, and failed as this board fails every read');
});

test('a receiver asked to stop, or whose session has ended, before it arms ends saying which, arming nothing', async () => {
  for (const [ending, ended] of [['stopped', 'stopped'], ['sessionEnded', 'session-ended']]) {
    const { io, armed } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '', effects: { process: () => ({ stopped: false, sessionEnded: false, [ending]: true }) } });
    const { exitCode, value } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
    assert.deepEqual([exitCode, value.ended, armed.length], [0, ended, 0], ending);
  }
});

test("a receiver records its arming with a waiter lease of the board's presence lease before it looks, and its waiter ended as it ends", async () => {
  const { io, records } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '' });
  const { exitCode } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([exitCode, records.map(({ kind, at, until }) => [kind, until === undefined ? undefined : until - at])], [2, [['waiter-armed', TIMING.leases.presence], ['waiter-ended', undefined]]]);
});

test('a codex receiver queues the wake on its session with codex queue, and reports a queue that does not exit 0 as failed for each message the wake held, releasing them from its session', async () => {
  const waiting = messageSaying('for the codex thread');
  const ran = [];
  const run = async (argv) => {
    ran.push(argv);
    return { status: 3 };
  };
  const { io, released } = ioWhoseReadsFail([waiting], { prompt: '', event: { hook_event_name: 'SessionStart', source: 'startup', session_id: 'codex-thread' }, effects: { run } });
  const { exitCode, value } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'codex', '--timeout', '1000', '--harness-process', JSON.stringify(CODEX_PROCESS)], io);
  assert.deepEqual([exitCode, value.handedOver, value.failed, value.ended], [0, [], [{ id: waiting.id.toString(), status: 3 }], 'timeout']);
  assert.deepEqual(released, [['codex-thread', [waiting.id.toString()]]]);
  assert.deepEqual(ran, [['codex', 'queue', '--thread', 'codex-thread', '--message', wakeText([framed(waiting, { reader: critic, maxBytes: wakeRoom(HARNESS_ROWS.codex.maxBytes) })], 0)]]);
});

test("a claude receiver whose event carries no session id fails as a hook does, arming nothing", async () => {
  for (const event of [{}, { session_id: 'not/a/session' }]) {
    const { io, armed } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '', event });
    const { exitCode, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
    assert.deepEqual([exitCode, armed.length], [1, 0], JSON.stringify(event));
    assert.match(stderr, /session/);
  }
});

test('a claude receiver armed by a SessionStart that takes the session up in a new process is handed again what the session never read, and one armed by a compaction is not', async () => {
  const lost = messageSaying('lost with its process');
  const receiveAt = async (source) => {
    const { io } = ioWhoseReadsFail([lost], { prompt: '', handed: [lost], event: { session_id: SESSION, hook_event_name: 'SessionStart', source } });
    return runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude', '--timeout', '1000'], io);
  };
  const resumed = await receiveAt('resume');
  assert.deepEqual([resumed.exitCode, resumed.value.handedOver], [2, [lost.id.toString()]]);
  const compacted = await receiveAt('compact');
  assert.deepEqual([compacted.exitCode, compacted.value.handedOver, compacted.value.ended], [0, [], 'timeout']);
});

test('a pi receiver given a session_start reason that starts a run is handed again what the session never read, and one given a reload is not', async () => {
  const lost = messageSaying('lost with its extension');
  const receiveAt = async (reason) => {
    const { io } = ioWhoseReadsFail([lost], { prompt: '', handed: [lost] });
    return runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'pi', '--session', SESSION, '--session-start', reason, '--timeout', '1000'], io);
  };
  const started = await receiveAt('startup');
  assert.deepEqual([started.exitCode, started.value.handedOver], [0, [lost.id.toString()]]);
  const reloaded = await receiveAt('reload');
  assert.deepEqual([reloaded.exitCode, reloaded.value.handedOver, reloaded.value.ended], [0, [], 'timeout']);
});

test('a receiver given --session-start where its row reads the run from its event fails as a hook does, arming nothing', async () => {
  const { io, armed } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '', event: { session_id: SESSION, hook_event_name: 'SessionStart', source: 'startup' } });
  const { exitCode, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude', '--session-start', 'startup'], io);
  assert.deepEqual([exitCode, armed.length], [1, 0]);
  assert.match(stderr, /takes no --session-start/);
});

test("a claude receiver left waiting to its row's longest wait renews itself then, and not before, exiting 2 with the note that needs no action on standard error", async () => {
  const { longestWait } = HARNESS_ROWS.claude;
  const { io, wakes } = ioWhoseReadsFail([], { prompt: '', event: { session_id: SESSION, hook_event_name: 'SessionStart', source: 'startup' }, firstEmptyLookEndsAt: longestWait - 1 });
  const { exitCode, value, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([exitCode, value.ended, value.handedOver, stderr, wakes], [2, 'renewed', [], RENEWAL_NOTE, [longestWait]]);
});

test("a receiver keeps the board's configured wake interval since the member's last wake before it wakes its session", async () => {
  const waiting = messageSaying('waiting');
  const { io, wakes } = ioWhoseReadsFail([waiting], { prompt: '', wakeInterval: 7000, wokenAt: 0 });
  const { exitCode, value } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([exitCode, value.handedOver, wakes], [2, [waiting.id.toString()], [7000]]);
});

test("an agy receiver's answer is the wake's text alone on standard output with exit 0, and the outcome stays the answer's value", async () => {
  const waiting = messageSaying('for the agy session');
  const { io } = ioWhoseReadsFail([waiting], { prompt: '' });
  const answer = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'agy', '--session', SESSION], io);
  assert.deepEqual([answer.exitCode, answer.value.handedOver, answer.value.ended, answer.stderr], [0, [waiting.id.toString()], 'handed-over', undefined]);
  assert.equal(answer.stdout, wakeText([framed(waiting, { reader: critic, maxBytes: wakeRoom(HARNESS_ROWS.agy.maxBytes, 2), lineEndBytes: 2 })], 0));
});

const CODEX_START = { hook_event_name: 'SessionStart', source: 'startup', session_id: 'codex-thread' };
const codexHook = (io, ...more) => runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'codex', ...more], io);

/**
 * `io` whose detaching is recorded in `detached` and answered by `copyEnds`, and whose harness
 * process is `harness`, which a case gives as undefined for one the hook cannot read; arming nothing itself, as a hook that detaches its receiver must not.
 */
function ioOfACodexHook({ copyEnds, harness }) {
  const { io, armed } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '', event: CODEX_START });
  const detached = [];
  return {
    armed,
    detached,
    io: { ...io, harnessProcess: async () => harness, board: async () => assert.fail('the hook opened the board'), detach: async (given) => { detached.push(given); return copyEnds; } },
  };
}

test("a codex hook starts its receiver apart from itself, giving it the event and the Codex process it read, and once that receiver serves ends at once, printing nothing", async () => {
  const { io, armed, detached } = ioOfACodexHook({ copyEnds: { serving: true }, harness: CODEX_PROCESS });
  const { exitCode, stdout, stderr } = await codexHook(io);
  assert.deepEqual([exitCode, stdout, stderr, armed], [0, '', undefined, []]);
  assert.deepEqual(detached, [{ harnessProcess: CODEX_PROCESS, input: await io.readStdin() }]);
});

test("a codex hook whose receiver ended before it served answers as that receiver did: its exit status and its reason", async () => {
  const { io } = ioOfACodexHook({ copyEnds: { status: 1, signal: null, stdout: '', stderr: 'board-receive: no board\n' }, harness: CODEX_PROCESS });
  const { exitCode, stdout, stderr } = await codexHook(io);
  assert.deepEqual([exitCode, stdout, stderr], [1, '', 'board-receive: no board\n']);
});

test("a codex hook whose receiver was ended by a signal before it served fails, saying so", async () => {
  const { io } = ioOfACodexHook({ copyEnds: { status: null, signal: 'SIGKILL', stdout: '', stderr: '' }, harness: CODEX_PROCESS });
  const { exitCode, stderr } = await codexHook(io);
  assert.equal(exitCode, 1);
  assert.match(stderr, /SIGKILL before it was armed/);
});

test("a codex hook that cannot read the Codex process it runs under starts no receiver, and fails saying why", async () => {
  const { io, detached } = ioOfACodexHook({ copyEnds: { serving: true }, harness: undefined });
  const { exitCode, stderr } = await codexHook(io);
  assert.deepEqual([exitCode, detached], [1, []]);
  assert.match(stderr, /harness process/);
});

test("a codex hook whose event names no session starts no receiver, failing where Codex shows it", async () => {
  const { io, detached } = ioOfACodexHook({ copyEnds: { serving: true }, harness: CODEX_PROCESS });
  const { exitCode, stderr } = await codexHook({ ...io, readStdin: async () => JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }) });
  assert.deepEqual([exitCode, detached], [1, []]);
  assert.match(stderr, /session/);
});

test("a receiver given the harness process to watch runs where it was started, watching that process", async () => {
  const watched = [];
  const { io } = ioWhoseReadsFail([], { prompt: '', event: CODEX_START });
  const effectsOf = io.receiverEffects;
  const { exitCode, value } = await codexHook({ ...io, receiverEffects: (how) => { watched.push(how); return effectsOf(); } }, '--timeout', '1000', '--harness-process', JSON.stringify(CODEX_PROCESS));
  assert.deepEqual([exitCode, value.ended, watched], [0, 'timeout', [{ watching: CODEX_PROCESS }]]);
});

test("a claude receiver, whose harness does not wait on its hooks, runs where it was started and watches its own ancestry", async () => {
  const watched = [];
  const { io } = ioWhoseReadsFail([], { prompt: '', event: { session_id: SESSION, hook_event_name: 'SessionStart', source: 'startup' } });
  const effectsOf = io.receiverEffects;
  const { value } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude', '--timeout', '1000'], { ...io, receiverEffects: (how) => { watched.push(how); return effectsOf(); } });
  assert.deepEqual([value.ended, watched], ['timeout', [{ watching: undefined }]]);
});

test("a codex hook in a session no member's prints nothing on standard output, starting no receiver", async () => {
  const { io, detached } = ioOfACodexHook({ copyEnds: { serving: true }, harness: CODEX_PROCESS });
  const { exitCode, stdout } = await runSingleCommand('board-receive', RECEIVE, ['--harness', 'codex'], { ...io, env: {} });
  assert.deepEqual([exitCode, stdout, detached], [0, '', []]);
});

test("every door Codex runs prints nothing on standard output when it succeeds, as Codex fails a hook whose output holds keys it does not know", async () => {
  const { io } = ioWhoseReadsFail([], { prompt: '', event: CODEX_START });
  const { exitCode, stdout } = await codexHook(io, '--timeout', '1000', '--harness-process', JSON.stringify(CODEX_PROCESS));
  assert.deepEqual([exitCode, stdout], [0, '']);
});

/**
 * `io` of a receiver started apart from its hook, whose board refuses it, whose starter still reads
 * its answer where `reading` says, and whose hand-overs are recorded in `ran`.
 */
function ioOfARefusedCopy({ reading }) {
  const { io } = ioWhoseReadsFail([], { prompt: '', event: CODEX_START });
  const ran = [];
  const effects = io.receiverEffects();
  return {
    ran,
    io: { ...io, board: async () => { throw new BoardRefusal('no-board', 'the board went away'); }, receiverEffects: () => ({ ...effects, startedApart: true, starterReads: () => reading, run: async (argv) => { ran.push(argv); return { status: 0 }; } }) },
  };
}

const asACopy = ['--harness-process', JSON.stringify(CODEX_PROCESS)];

test("a receiver started apart whose starter no longer hears it, refused before it is armed, tells its session why through the row's hand-over and is refused", async () => {
  const { io, ran } = ioOfARefusedCopy({ reading: false });
  const { exitCode } = await codexHook(io, ...asACopy);
  assert.equal(exitCode, 1);
  assert.deepEqual(ran, [handOverCommand(HARNESS_ROWS.codex, { session: SessionId.parse('codex-thread'), text: endedUnheard(new BoardRefusal('no-board', 'the board went away')) })]);
});

test('a receiver started apart whose starter still hears it, refused, tells its session nothing, as its starter passes the refusal on', async () => {
  const { io, ran } = ioOfARefusedCopy({ reading: true });
  const { exitCode, stderr } = await codexHook(io, ...asACopy);
  assert.deepEqual([exitCode, ran], [1, []]);
  assert.match(stderr, /the board went away/);
});

test("a receiver started apart that fails once it serves tells its session why, even where its starter's pipe still takes a write", async () => {
  const { io } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '', event: CODEX_START });
  const ran = [];
  const effects = io.receiverEffects();
  const board = async (limit) => {
    const opened = await io.board(limit);
    return { ...opened, port: { ...opened.port, commitWake: async () => { throw new BoardRefusal('no-board', 'the board went away'); } } };
  };
  const { exitCode } = await codexHook({ ...io, board, receiverEffects: () => ({ ...effects, startedApart: true, starterReads: () => true, run: async (argv) => { ran.push(argv); return { status: 0 }; } }) }, ...asACopy);
  assert.equal(exitCode, 1);
  assert.deepEqual(ran, [handOverCommand(HARNESS_ROWS.codex, { session: SessionId.parse('codex-thread'), text: endedUnheard(new BoardRefusal('no-board', 'the board went away')) })]);
});

test("on a harness whose doors print nothing, a door prints nothing on standard output whatever its answer carries for it", async () => {
  const { io } = ioOfACodexHook({ copyEnds: { status: 1, signal: null, stdout: 'what the receiver printed\n', stderr: 'why\n' }, harness: CODEX_PROCESS });
  const { exitCode, stdout, stderr } = await codexHook(io);
  assert.deepEqual([exitCode, stdout, stderr], [1, '', 'why\n']);
});

/** A process's standard streams and exit status, keeping what each stream was given. */
function recordingProcess() {
  const writer = () => {
    const written = [];
    return { written, write: (chunk) => { written.push(String(chunk)); return true; } };
  };
  return { stdout: writer(), stderr: writer(), exitCode: undefined };
}

test('finish prints an answer that has standard output text as that text alone, and any other answer as its JSON value on its own line', () => {
  const to = recordingProcess();
  finish({ exitCode: 0, value: { ended: 'handed-over' }, stdout: 'the text\n' }, to);
  finish({ exitCode: 0, value: { ended: 'timeout' } }, to);
  assert.deepEqual(to.stdout.written, ['the text\n', '{"ended":"timeout"}\n']);
});

test("finish writes an answer's standard error text to standard error alone, and sets the answer's exit status", () => {
  const to = recordingProcess();
  finish({ exitCode: 2, value: { ended: 'handed-over' }, stderr: 'the reason\n' }, to);
  assert.deepEqual([to.stdout.written, to.stderr.written, to.exitCode], [['{"ended":"handed-over"}\n'], ['the reason\n'], 2]);
});

test('a receiver that leaves the ask of a kept read waiting on the board says it gave up, so its process ends once it has handed over', async () => {
  const waiting = messageSaying('waiting');
  const neverAnswered = () => new Promise(() => {});
  const { io } = ioWhoseReadsFail([waiting], { prompt: 'no frame here', kept: ['01JF0000000000000000000KPT'], markRead: neverAnswered });
  const outcome = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([outcome.exitCode, outcome.value.handedOver, outcome.value.kept, outcome.gaveUp], [2, [waiting.id.toString()], ['01JF0000000000000000000KPT'], true]);
});

test('a receiver that fails with the ask of a kept read still waiting says it gave up beside its refusal', async () => {
  const waiting = messageSaying('waiting');
  const { io } = ioWhoseReadsFail([waiting], { prompt: 'no frame here', kept: ['01JF0000000000000000000KPT'], markRead: () => new Promise(() => {}), commitFailure: new BoardRefusal('board-failed', 'the wake could not be committed') });
  const outcome = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([outcome.exitCode, outcome.value.refused, outcome.gaveUp], [1, 'board-failed', true]);
});

test('a receiver whose every ask was answered does not say it gave up', async () => {
  const waiting = messageSaying('waiting');
  const { io } = ioWhoseReadsFail([waiting], { prompt: 'no frame here', kept: ['01JF0000000000000000000KPT'], markRead: async () => ({ recorded: true }) });
  const outcome = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([outcome.exitCode, outcome.value.read, outcome.gaveUp], [2, ['01JF0000000000000000000KPT'], undefined]);
});

test("a receiver that leaves its turn's record waiting on the board says it gave up", async () => {
  const waiting = messageSaying('waiting');
  const { io } = ioWhoseReadsFail([waiting], { prompt: 'no frame here', turnNeverAnswered: true });
  const outcome = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([outcome.exitCode, outcome.value.handedOver, outcome.value.turnFailed, outcome.gaveUp], [2, [waiting.id.toString()], GIVEN_UP, true]);
});
