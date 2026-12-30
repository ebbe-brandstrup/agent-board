import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { agyHook } from '../src/agy/hooks.mjs';
import { memberIdentity } from '../src/agy/member-brief.mjs';
import { receiverCommand, startInstruction, stopInstruction } from '../src/agy/receiver-command.mjs';
import { EMPTY_TURN_RECORD } from '../src/turn-record.mjs';
import { entrySplitter } from '../src/turns/appended-entries.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { STEP_WAIT_MS } from '../src/receiver/step-wait.mjs';
import { memberRecordOperations } from '../src/member-records.mjs';
import { armedWaiter, RECEIVER_WALK } from '../src/receiver/receiver-walk.mjs';
import { receiverAnswers } from '../src/receiver/receiver.mjs';
import { answeredWalk } from '../src/walk.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { keptHeld } from './support/values/receiver/kept-reads.mjs';
import { otherWorkFirst, steppedClock, virtualClock } from './support/values/clock.mjs';

const critic = MemberId.parse('run/critic');
const PLUGIN_ROOT = '/plugins/agent-board';
const env = { BOARD_MEMBER: critic.toString(), PLUGIN_ROOT };
const CONVERSATION = 'conversation-1';
const eventOf = (name, fields = {}) => ({ conversationId: CONVERSATION, rootConversationId: CONVERSATION, transcriptPath: '/transcript', artifactDirectoryPath: '/artifacts', hookEventName: name, ...fields });
const typed = (count) => `${Array.from({ length: count }, (_, index) => JSON.stringify({ step_index: index, type: 'USER_INPUT', content: `prompt ${index}` })).join('\n')}\n`;
const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: MemberId.parse('run/builder'), thread: id, text, verifiedBy: 'credential' };
};

/** The time the board's clock reads for the hooks, and its turn lease. */
const START = msOfTime('2026-12-10T00:00:00.000Z');
const CLOCK = virtualClock(START);
/** When agy made the event a hook is run for, as the hook's process started: before the board's clock reads once the hook opens it. */
const MADE = START - 120;
const TURN_LEASE = 600_000;
/** The agy process the hooks run in, as its process identity reads. */
const AGY_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const AGY_PROCESS_2 = Object.freeze({ host: 'the-host', pid: 5353, startedAt: '1797064999.123456' });
/** An argument of a call on the board as a case reads it: an event as its JSON, anything else as its text. */
const asRecorded = (arg) => (arg?.constructor === Object ? JSON.stringify(arg) : String(arg));

/**
 * What the hooks reach: a board whose answers and reads are the ones given, and a file system holding
 * `files`, a transcript of one typed prompt by default, which a hook's writes change in place unless
 * `unwritable` refuses them. Every operation a hook calls on the board is recorded in `calls`, one the
 * double gives no answer for included, so a case sees every read a hook makes. The board is not
 * thenable, as a port is not, so awaiting it gives the board itself. `markRead` answers each ask of
 * a read, where `refusal` does not refuse every call.
 */
function reaching({ present = false, attached = present, ended = false, presentFor = CONVERSATION, presentIn = AGY_PROCESS, harnessProcess = AGY_PROCESS, armed, refusal, files = { '/transcript': typed(1) }, unwritable = false, markRead = () => ({ recorded: true }), members = [] } = {}) {
  const calls = [];
  const startedApart = [];
  const fail = () => { if (refusal !== undefined) throw refusal; };
  const answers = {
    ownPresence: () => ({ present, receiverAttached: attached, receiverEnded: ended, ...(present || ended || armed !== undefined ? { session: presentFor, harness: presentIn } : {}), ...(armed === undefined ? {} : { receiver: BoardId.parse(armed) }) }),
    markRead,
    members: () => members,
    changeTurn: (_member, change) => change(EMPTY_TURN_RECORD),
  };
  const operation = (name) => async (...args) => {
    calls.push([name, ...args.map(asRecorded)]);
    fail();
    return answers[name]?.(...args);
  };
  const isAnOperation = (name) => typeof name === 'string' && name !== 'then';
  const port = new Proxy({}, { get: (_, name) => (isAnOperation(name) ? operation(name) : undefined) });
  const io = {
    board: async () => { calls.push(['open']); return { port, timing: { clock: virtualClock(START), leases: { turn: TURN_LEASE } } }; },
    port: async () => { calls.push(['open']); return port; },
    keptReads: async () => keptHeld(),
    begunTurns: async () => keptHeld(),
    clock: CLOCK,
    readFile: async (file) => {
      if (files[file] !== undefined) return files[file];
      throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    },
    writeFile: async (file, text) => {
      if (unwritable) throw Object.assign(new Error(`EACCES: ${file}`), { code: 'EACCES' });
      files[file] = text;
    },
    harnessProcess: async () => harnessProcess,
    eventTime: async () => MADE,
    entriesOf: (file) => async () => entrySplitter()(Buffer.from(files[file] ?? '')),
    agyIdle: () => async () => [],
    detach: async (given) => { startedApart.push(given); return { serving: true }; },
  };
  return { io, calls, files, startedApart };
}

const run = (name, event, reaches, environment = env) => agyHook(name, { env: environment, input: JSON.stringify(event), io: reaches.io });
const COMMAND = receiverCommand({ pluginRoot: PLUGIN_ROOT, member: critic.toString() });
const BRIEF = memberIdentity({ member: critic, boardCommand: `${PLUGIN_ROOT}/board.mjs` });

/** A turn's model call after its first. */
const LATER_CALL = eventOf('PreInvocation', { initialNumSteps: 2, invocationNum: 1 });

const EVENTS = {
  'session-start': eventOf('SessionStart'),
  'pre-invocation': eventOf('PreInvocation', { initialNumSteps: 0, invocationNum: 0 }),
  'post-invocation': eventOf('PostInvocation', { initialNumSteps: 0 }),
  stop: eventOf('Stop', { continuationActive: false, fullyIdle: true }),
};

test('A12 without BOARD_MEMBER each hook answers `{}`, opens no board and reports nothing', async () => {
  for (const [name, event] of Object.entries(EVENTS)) {
    for (const environment of [{ PLUGIN_ROOT }, { PLUGIN_ROOT, BOARD_MEMBER: '' }]) {
      const reaches = reaching();
      assert.deepEqual(await run(name, event, reaches, environment), { stdout: '{}', stderr: '' }, name);
      assert.deepEqual(reaches.calls, [], name);
    }
  }
});

test('A13 with a board that refuses, each hook answers its event\'s valid shape and reports the refusal on standard error', async () => {
  const framedStep = JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(messageSaying('hi'), { reader: critic }) });
  const events = {
    'session-start': EVENTS['session-start'],
    'pre-invocation': EVENTS['pre-invocation'],
    'post-invocation': eventOf('PostInvocation', { initialNumSteps: 1 }),
    stop: EVENTS.stop,
  };
  for (const [name, event] of Object.entries(events)) {
    const reaches = reaching({ refusal: new BoardRefusal('no-board', 'there is no board here'), files: { '/transcript': `${framedStep}\n` } });
    const { stdout, stderr } = await run(name, event, reaches);
    assert.equal(stdout, '{}', name);
    assert.match(stderr, /there is no board here/, name);
    assert.ok(reaches.calls.some(([call]) => call !== 'open'), `${name} reached the board`);
  }
});

test('a model call whose read the board refuses, while its turn is recorded, reports the refusal in its words on standard error and answers {}', async () => {
  const framedStep = JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(messageSaying('hi'), { reader: critic }) });
  const reaches = reaching({ files: { '/transcript': `${framedStep}\n` }, markRead: () => { throw new BoardRefusal('not-granted', 'the credential is not run/critic\'s'); } });
  const { stdout, stderr } = await run('post-invocation', eventOf('PostInvocation', { initialNumSteps: 1 }), reaches);
  assert.ok(reaches.calls.some(([call]) => call === 'recordLayer'), 'the turn was recorded');
  assert.deepEqual([stdout, /not-granted: the credential is not run\/critic's/.test(stderr)], ['{}', true], stderr);
});

/** What `hook` answered once the work it queued has run, or that it still waits, as on a board that never answers and with no deadline of its own; the clock is virtual, so a deadline passes in a moment. */
async function endedOrStillWaiting(hook) {
  const stillWaiting = (async () => {
    for (let turn = 0; turn < 100; turn += 1) await otherWorkFirst();
    return 'still waiting on the board';
  })();
  return Promise.race([hook, stillWaiting]);
}

test("a pre-invocation hook whose board never answers its turn's record ends by the step's bound, prints {} and reports the lost start", async () => {
  const { io } = reaching();
  const neverAnswers = () => new Promise(() => {});
  const startedAt = CLOCK.now();
  const answered = await endedOrStillWaiting(agyHook('pre-invocation', { env, input: JSON.stringify(EVENTS['pre-invocation']), io: { ...io, board: neverAnswers, port: neverAnswers } }));
  assert.deepEqual([answered.stdout, answered.gaveUp, CLOCK.now() - startedAt], ['{}', true, STEP_WAIT_MS]);
  assert.match(answered.stderr, /^board-agy-hook pre-invocation: the start of your turn was not recorded, as the board did not answer by the deadline; .*\nboard-agy-hook pre-invocation: its event was not answered, as the board did not answer by the deadline\n$/);
});

test("a stop hook whose board never answers, its turn's record nor its presence, ends both waits by the hook's one deadline, prints {} and reports the lost end", async () => {
  const { io } = reaching();
  const neverAnswers = () => new Promise(() => {});
  const startedAt = CLOCK.now();
  const answered = await endedOrStillWaiting(agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: { ...io, board: neverAnswers, port: neverAnswers } }));
  assert.deepEqual([answered.stdout, answered.gaveUp, CLOCK.now() - startedAt], ['{}', true, STEP_WAIT_MS]);
  assert.match(answered.stderr, /^board-agy-hook stop: the end of your turn was not recorded, as the board did not answer by the deadline; .*\nboard-agy-hook stop: its event was not answered, as the board did not answer by the deadline\n$/);
});

test('a model call whose read the board never answers ends by the read step\'s bound, says it gave up, and keeps the read', async () => {
  const shown = messageSaying('hi');
  const framedStep = JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(shown, { reader: critic }) });
  const reaches = reaching({ files: { '/transcript': `${framedStep}\n` }, markRead: () => new Promise(() => {}) });
  const startedAt = CLOCK.now();
  const answered = await run('post-invocation', eventOf('PostInvocation', { initialNumSteps: 1 }), reaches);
  assert.deepEqual([answered.stdout, answered.gaveUp, CLOCK.now() - startedAt], ['{}', true, STEP_WAIT_MS]);
  assert.match(answered.stderr, /a read of yours is not written yet, as .*; it is kept on this machine and asked for again by itself/);
});

test('a hook whose event is not a JSON object with its conversation, or whose board fails with an error that is no refusal, still answers `{}`', async () => {
  for (const name of Object.keys(EVENTS)) {
    for (const input of ['', 'not json', '[]', '{"conversationId":"c"}']) {
      const { stdout, stderr } = await agyHook(name, { env, input, io: reaching().io });
      assert.deepEqual([stdout, stderr === ''], ['{}', false], `${name} ${input}`);
    }
  }
  const fault = async () => { throw new TypeError('a fault'); };
  const broken = { board: fault, port: fault, clock: CLOCK, readFile: async () => '', writeFile: async () => {}, harnessProcess: async () => AGY_PROCESS, eventTime: async () => MADE, detach: async () => ({ serving: true }) };
  assert.deepEqual(await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: broken }), { stdout: '{}', stderr: `board-agy-hook stop: the end of your turn was not recorded, as a fault; others see you working until your turn's claim lapses, unless a later event of yours is recorded first\nboard-agy-hook stop: a fault\n` });
});

test('an unknown hook name is refused, and answers nothing a hook would', async () => {
  await assert.rejects(agyHook('start', { env, input: '{}', io: reaching().io }), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation');
});

test("A42: Stop has board-turn started apart from the hook with the event, to file the turn once agy has ended it, and says so where that failed", async () => {
  const reaches = reaching({ present: true });
  assert.deepEqual(await run('stop', EVENTS.stop, reaches), { stdout: '{}', stderr: '' });
  assert.deepEqual(reaches.startedApart, [{ input: JSON.stringify(EVENTS.stop), harnessProcess: AGY_PROCESS, command: { name: 'board-turn', args: ['--harness', 'agy', '--event', 'Stop'] } }]);
  const failing = { ...reaches.io, detach: async () => ({ status: 1, signal: null, stdout: '', stderr: 'board-turn: why\n' }) };
  assert.deepEqual(await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: failing }), { stdout: '{}', stderr: 'board-turn: why\n' });
});

test("A42: before the model is first asked in a turn, the agent is told its prompt's message id between its brief and the receiver's instruction, and no id where the member records nobody", async () => {
  const prompt = JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nbump node\n</USER_REQUEST>' });
  const files = { '/transcript': `${prompt}\n` };
  const { stdout, stderr } = await run('pre-invocation', EVENTS['pre-invocation'], reaching({ files, members: [{ id: MemberId.parse('owner'), recorded: true }] }));
  const [{ systemMessage: { systemMessage: text } }] = JSON.parse(stdout).injectSteps;
  const [beside, between] = [`${BRIEF}\n\n`, `\n\n${startInstruction(COMMAND)}`];
  assert.ok(text.startsWith(beside) && text.endsWith(between), text);
  assert.match(text.slice(beside.length, -between.length), /^agent-board keeps owner's conversations .*its message id is \w{26}\..*: node '\/.*\/board\.mjs' ask --as run\/critic /s);
  assert.equal(stderr, '');
  const unrecorded = await run('pre-invocation', EVENTS['pre-invocation'], reaching({ files: { '/transcript': files['/transcript'] } }));
  assert.deepEqual(JSON.parse(unrecorded.stdout), injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`));
});

test('Stop has the turn filed though the board cannot say whether a receiver serves, and sends the agent back though the filing could not start', async () => {
  const unanswered = reaching({ refusal: new BoardRefusal('no-board', 'there is no board here') });
  await run('stop', EVENTS.stop, unanswered);
  assert.equal(unanswered.startedApart.length, 1);
  const unfiled = reaching({ present: false });
  const { stdout, stderr } = await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: { ...unfiled.io, detach: async () => { throw new Error('no process'); } } });
  assert.deepEqual([JSON.parse(stdout), stderr], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, 'board-agy-hook stop: no process\n']);
});

test('Stop sends the agent back with the instruction naming the receiver command where the member is not present', async () => {
  const reaches = reaching({ present: false });
  const { stdout, stderr } = await run('stop', EVENTS.stop, reaches);
  assert.deepEqual([JSON.parse(stdout), stderr], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, '']);
});

test('Stop that has decided to send the agent back answers continue though its deadline passes while it writes the record of it', async () => {
  const reaches = reaching({ present: false });
  const write = reaches.io.writeFile;
  const slowWrite = async (file, text) => { CLOCK.advance(STEP_WAIT_MS * 2); await write(file, text); };
  const { stdout, stderr, gaveUp } = await endedOrStillWaiting(agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: { ...reaches.io, writeFile: slowWrite } }));
  assert.deepEqual([JSON.parse(stdout), stderr, gaveUp], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, '', undefined]);
});

test('Stop answers {} where the member is present for its conversation', async () => {
  assert.equal((await run('stop', EVENTS.stop, reaching({ present: true }))).stdout, '{}');
});

test("Stop sends the agent back where the member is present for another conversation of the hook's own agy process, as a fork or a clear leaves it", async () => {
  const { stdout } = await run('stop', EVENTS.stop, reaching({ present: true, presentFor: 'conversation-before-the-fork' }));
  assert.deepEqual(JSON.parse(stdout), { decision: 'continue', reason: stopInstruction(COMMAND) });
});

test('Stop answers {} where the member is present for a conversation of another agy process, which that session keeps', async () => {
  const anotherAgy = { ...AGY_PROCESS, pid: AGY_PROCESS.pid + 1 };
  const { stdout, stderr } = await run('stop', EVENTS.stop, reaching({ present: true, presentFor: 'conversation-of-another-agy', presentIn: anotherAgy }));
  assert.deepEqual([stdout, stderr], ['{}', '']);
});

test('Stop sends the agent back where the member is not present, whatever other background commands agy says still run', async () => {
  const busy = eventOf('Stop', { continuationActive: true, fullyIdle: false });
  const { stdout } = await run('stop', busy, reaching({ present: false }));
  assert.deepEqual(JSON.parse(stdout), { decision: 'continue', reason: stopInstruction(COMMAND) });
});

const RECEIVER_A = BoardId.fresh(systemClock).toString();
const RECEIVER_B = BoardId.fresh(systemClock).toString();
const decisionOf = async (reaches) => (await run('stop', EVENTS.stop, reaches)).stdout;

test('Stop sends the agent back once, and again only after a receiver of the member was armed or the conversation prompted since', async () => {
  const reaches = reaching({ armed: RECEIVER_A });
  const sendBack = JSON.stringify({ decision: 'continue', reason: stopInstruction(COMMAND) });
  assert.equal(await decisionOf(reaches), sendBack);
  assert.equal(await decisionOf(reaches), '{}', 'nothing changed since the agent was sent back');
  assert.equal(await decisionOf(reaching({ armed: RECEIVER_B, files: reaches.files })), sendBack, 'a receiver was armed since');
  assert.equal(await decisionOf(reaching({ armed: RECEIVER_B, files: reaches.files })), '{}');
  reaches.files['/transcript'] = typed(2);
  assert.equal(await decisionOf(reaching({ armed: RECEIVER_B, files: reaches.files })), sendBack, 'a prompt was typed since');
});

test('Stop sends the agent back again where its last asking reached the agent beside a message, which the agent answered in place of starting the receiver', async () => {
  const message = messageSaying('comes as the turn ends');
  const steps = (...added) => [{ type: 'USER_INPUT', content: 'hello' }, { type: 'PLANNER_RESPONSE' }, ...added].map((step, index) => `${JSON.stringify({ step_index: index, ...step })}\n`).join('');
  const sendBack = JSON.stringify({ decision: 'continue', reason: stopInstruction(COMMAND) });
  const asEnding = reaching({ armed: RECEIVER_A, files: { '/transcript': steps() } });
  assert.equal(await decisionOf(asEnding), sendBack);
  const besideTheMessage = steps({ type: 'SYSTEM_MESSAGE', content: stopInstruction(COMMAND) }, { type: 'SYSTEM_MESSAGE', content: framed(message, { reader: critic }) }, { type: 'PLANNER_RESPONSE' });
  const answered = reaching({ armed: RECEIVER_A, files: { ...asEnding.files, '/transcript': besideTheMessage } });
  assert.equal(await decisionOf(answered), sendBack);
  assert.equal(await decisionOf(reaching({ armed: RECEIVER_A, files: answered.files })), '{}', 'and once for that message');
});

test('Stop sends the agent back nowhere it cannot remember having done so: an unwritable record, or an event without its folder, answers {} and says why', async () => {
  const unwritable = await run('stop', EVENTS.stop, reaching({ unwritable: true }));
  assert.equal(unwritable.stdout, '{}');
  assert.match(unwritable.stderr, /EACCES/);
  const { artifactDirectoryPath, ...withoutFolder } = EVENTS.stop;
  const homeless = await run('stop', withoutFolder, reaching());
  assert.equal(homeless.stdout, '{}');
  assert.match(homeless.stderr, /artifactDirectoryPath/);
});

test('Stop without the plugin\'s folder answers {} and says why, as it cannot name the receiver command', async () => {
  const { stdout, stderr } = await run('stop', EVENTS.stop, reaching(), { BOARD_MEMBER: 'run/critic' });
  assert.equal(stdout, '{}');
  assert.match(stderr, /PLUGIN_ROOT/);
});

test('every hook in a subagent\'s conversation answers `{}` and opens no board', async () => {
  for (const [name, event] of Object.entries(EVENTS)) {
    const reaches = reaching();
    assert.deepEqual(await run(name, { ...event, conversationId: 'a-subagent' }, reaches), { stdout: '{}', stderr: '' }, name);
    assert.deepEqual(reaches.calls, [], name);
  }
});

test("PostInvocation marks read, as the member, each message framed in what the model call showed since the board was last told of reads, records it told up to the call's response in the conversation's folder, and answers {}", async () => {
  const [seen, newly] = [messageSaying('already shown'), messageSaying('new')];
  const step = (index, type, content) => JSON.stringify({ step_index: index, source: 'MODEL', type, content });
  const transcript = [step(0, 'SYSTEM_MESSAGE', framed(seen, { reader: critic })), step(1, 'PLANNER_RESPONSE', 'ok'), step(2, 'SYSTEM_MESSAGE', framed(newly, { reader: critic })), step(3, 'PLANNER_RESPONSE', 'seen')].join('\n') + '\n';
  const files = { '/transcript': transcript, '/artifacts/scratch/agent-board-read-through.json': JSON.stringify({ readThrough: 1 }) };
  const reaches = reaching({ files });
  assert.deepEqual(await run('post-invocation', eventOf('PostInvocation', { initialNumSteps: 3 }), reaches), { stdout: '{}', stderr: '' });
  assert.deepEqual(reaches.calls, [['open'], ['recordLayer', 'run/critic', JSON.stringify({ kind: 'in-turn', session: CONVERSATION, at: MADE, turnLease: TURN_LEASE, harness: AGY_PROCESS })], ['open'], ['markRead', newly.id.toString(), 'run/critic']]);
  assert.deepEqual(JSON.parse(files['/artifacts/scratch/agent-board-read-through.json']), { readThrough: 3 });
});

test("a hook within a turn whose turn event cannot be recorded, as for a conversation id that is no session, still answers its event and reports nothing, as the turn's end does", async () => {
  const shown = messageSaying('shown');
  const transcript = `${JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(shown, { reader: critic }) })}\n`;
  const reaches = reaching({ files: { '/transcript': transcript } });
  const { stdout, stderr } = await run('post-invocation', eventOf('PostInvocation', { conversationId: 'a.b', rootConversationId: 'a.b', initialNumSteps: 1 }), reaches);
  assert.deepEqual([stdout, reaches.calls.filter(([call]) => call !== 'open')], ['{}', [['markRead', shown.id.toString(), 'run/critic']]]);
  assert.equal(stderr, '');
});

test("each hook records the turn event of the hook it is run as, whether or not its event names itself", async () => {
  const meanings = { 'pre-invocation': 'turn-started', 'post-invocation': 'in-turn', stop: 'turn-ended' };
  for (const [name, kind] of Object.entries(meanings)) {
    const reaches = reaching();
    await run(name, { ...EVENTS[name], hookEventName: undefined }, reaches);
    const expected = ['recordLayer', 'run/critic', JSON.stringify({ kind, session: CONVERSATION, at: MADE, turnLease: TURN_LEASE, harness: AGY_PROCESS })];
    assert.ok(reaches.calls.some((call) => JSON.stringify(call) === JSON.stringify(expected)), name);
  }
});

/**
 * A board whose member records are kept as every board keeps them (`memberRecordOperations`), in
 * memory, where a receiver's first write of its member's record can be held once it has landed.
 */
function boardWithAHeldArming() {
  const records = new Map();
  const store = {
    read: async (member) => records.get(member.toString()),
    readOwn: async (member) => records.get(member.toString()),
    change: async (member, changeOf) => {
      const changed = await changeOf(records.get(member.toString()));
      if (changed !== undefined) records.set(member.toString(), changed);
      return changed;
    },
  };
  const clock = virtualClock(msOfTime('2026-12-01T10:00:00.000Z'));
  const ops = memberRecordOperations(store, { clock, harnessLives: async () => 'alive' });
  let held;
  const port = {
    ...ops,
    conversationsUnder: async () => ({ prompted: [], holding: [] }),
    recordBaseline: async (member, event) => {
      const written = await ops.recordBaseline(member, event);
      const holding = held;
      held = undefined;
      if (holding !== undefined) {
        holding.reached();
        await holding.released;
      }
      return written;
    },
  };
  const holdOnceTheNextWriteLands = () => {
    let release;
    const reached = new Promise((resolve) => { held = { reached: resolve, released: new Promise((released) => { release = released; }) }; });
    return { reached, release: () => release() };
  };
  return { port, clock, holdOnceTheNextWriteLands };
}

test("an agy Stop made once a receiver's first write of its arming has landed, before the arming returns, does not send the session back again", async () => {
  const board = boardWithAHeldArming();
  const files = { '/transcript': typed(1) };
  const hooksReach = { ...reaching({ files }).io, port: async () => board.port };
  const stop = async () => (await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: hooksReach })).stdout;
  assert.equal(JSON.parse(await stop()).decision, 'continue', 'no receiver yet, so the agent is sent back');
  const held = board.holdOnceTheNextWriteLands();
  const effects = { now: board.clock.now, process: () => ({ stopped: false, sessionEnded: false }), harnessProcess: async () => Object.freeze({ host: 'the-host', pid: 4242, startedAt: 'then' }) };
  const arming = answeredWalk(armedWaiter({ session: SessionId.parse(CONVERSATION), receiver: BoardId.fresh(systemClock), presence: 30_000, harness: await effects.harnessProcess() }), receiverAnswers({ port: board.port, member: critic, effects }), RECEIVER_WALK);
  await held.reached;
  const meanwhile = await stop();
  held.release();
  await arming;
  assert.equal(meanwhile, '{}', 'the receiver is armed, so it is present');
  assert.equal(await stop(), '{}', 'the receiver it started is present');
});

test("a Stop whose turn's end the board refuses to record decides from the member's own record as it stands, read once, and reports the refusal", async () => {
  const reaches = reaching();
  const port = await reaches.io.port();
  const refusing = { ownPresence: port.ownPresence, recordLayer: async () => { throw new BoardRefusal('bad-record', 'the record is damaged'); } };
  const { stdout, stderr } = await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: { ...reaches.io, port: async () => refusing, board: async () => ({ ...await reaches.io.board(), port: refusing }) } });
  assert.deepEqual([JSON.parse(stdout).decision, /the end of your turn was not recorded, as the record is damaged/.test(stderr)], ['continue', true], stderr);
  assert.equal(reaches.calls.filter(([call]) => call === 'ownPresence').length, 1);
});

test('a model call whose transcript cannot be read still records its turn, and reports why it read nothing', async () => {
  const reaches = reaching({ files: {} });
  const { stdout, stderr } = await run('post-invocation', eventOf('PostInvocation', { initialNumSteps: 1 }), reaches);
  assert.ok(reaches.calls.some(([call]) => call === 'recordLayer'), 'the turn was recorded');
  assert.deepEqual([stdout, /transcript/.test(stderr)], ['{}', true], stderr);
});

const injected = (text) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });

test('A11 session-start, pre-invocation, and stop emit brief once per run and receiver instruction when needed, and {} when already present or told for the same cause', async () => {
  // Fresh conversation at session-start (transcript not created yet -> ENOENT -> prompts 0)
  const fresh = reaching({ present: false, files: {} });
  const started = await run('session-start', EVENTS['session-start'], fresh);
  assert.deepEqual([JSON.parse(started.stdout), started.stderr], [injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`), '']);
  assert.deepEqual(Object.keys(JSON.parse(fresh.files[KEPT_BY_HOOKS]).told), ['session-start']);
  assert.ok(fresh.calls.some(([call, member, session, opts]) => call === 'startRun' && member === critic.toString() && session === CONVERSATION && opts === JSON.stringify({ holder: AGY_PROCESS, keptForItsHolder: true, prompted: true })));

  // Already present and already told for this run -> {}
  const alreadyPresent = reaching({ present: true, files: fresh.files });
  assert.deepEqual(await run('session-start', EVENTS['session-start'], alreadyPresent), { stdout: '{}', stderr: '' });
  assert.deepEqual(await run('pre-invocation', EVENTS['pre-invocation'], alreadyPresent), { stdout: '{}', stderr: '' });

  // Resumed conversation with no SessionStart: first pre-invocation (invocationNum: 0) emits brief + receiver and calls startRun
  const resumed = reaching({ present: false, files: { '/transcript': typed(1) } });
  const firstCall = await run('pre-invocation', EVENTS['pre-invocation'], resumed);
  assert.deepEqual([JSON.parse(firstCall.stdout), firstCall.stderr], [injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`), '']);
  assert.deepEqual(Object.keys(JSON.parse(resumed.files[KEPT_BY_HOOKS]).told), ['first-model-call']);
  assert.ok(resumed.calls.some(([call, member, session]) => call === 'startRun' && member === critic.toString() && session === CONVERSATION));

  // A later model call of the same turn does not repeat the first one's telling
  assert.deepEqual(await run('pre-invocation', LATER_CALL, reaching({ present: false, files: resumed.files })), { stdout: '{}', stderr: '' });

  // Stop after pre-invocation told the agent, when no receiver armed during the turn, still fires its fallback once, and never loops
  const stopFallback = await run('stop', EVENTS.stop, reaching({ present: false, files: resumed.files }));
  assert.deepEqual([JSON.parse(stopFallback.stdout), stopFallback.stderr], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, '']);
  assert.deepEqual(await run('stop', EVENTS.stop, reaching({ present: false, files: resumed.files })), { stdout: '{}', stderr: '' });

  // PreInvocation does not repeat SessionStart's telling on the same turn
  const startThenPre = reaching({ present: false, files: { '/transcript': typed(1) } });
  const fromStart = await run('session-start', EVENTS['session-start'], startThenPre);
  assert.deepEqual([JSON.parse(fromStart.stdout), fromStart.stderr], [injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`), '']);
  assert.deepEqual(await run('pre-invocation', EVENTS['pre-invocation'], reaching({ present: false, files: startThenPre.files })), { stdout: '{}', stderr: '' });
  // And Stop still fires its fallback once if no receiver armed after SessionStart told the agent
  const fallbackAfterStart = await run('stop', EVENTS.stop, reaching({ present: false, files: startThenPre.files }));
  assert.deepEqual([JSON.parse(fallbackAfterStart.stdout), fallbackAfterStart.stderr], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, '']);
  assert.deepEqual(await run('stop', EVENTS.stop, reaching({ present: false, files: startThenPre.files })), { stdout: '{}', stderr: '' });

  // Present for this conversation at session-start, but never told brief for this run -> brief only, then {}
  const presentUntold = reaching({ present: true, files: {} });
  const briefOnly = await run('session-start', EVENTS['session-start'], presentUntold);
  assert.deepEqual([JSON.parse(briefOnly.stdout), briefOnly.stderr], [injected(BRIEF), '']);
  assert.deepEqual(await run('session-start', EVENTS['session-start'], presentUntold), { stdout: '{}', stderr: '' });
});

test('emitting only brief at session-start or pre-invocation does not suppress Stop when the receiver later becomes absent with unchanged armed and prompts', async () => {
  const files = { '/transcript': typed(1) };
  const atStart = reaching({ present: true, armed: RECEIVER_A, files });
  const started = await run('session-start', EVENTS['session-start'], atStart);
  assert.deepEqual([JSON.parse(started.stdout), started.stderr], [injected(BRIEF), '']);

  // Receiver becomes absent with the same armed id and prompt count: Stop must still ask to start it
  const atStop = reaching({ present: false, armed: RECEIVER_A, files });
  const stopped = await run('stop', EVENTS.stop, atStop);
  assert.deepEqual([JSON.parse(stopped.stdout), stopped.stderr], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, '']);

  // Brief was already recorded and preserved by Stop, so a subsequent pre-invocation does not repeat it
  const nextPre = reaching({ present: true, armed: RECEIVER_A, files });
  assert.deepEqual(await run('pre-invocation', EVENTS['pre-invocation'], nextPre), { stdout: '{}', stderr: '' });
});

test("REACH10 a model call and a turn's end decide from the member's record as their own turn event left it, asking the board for nothing more, so a board that answers that one write in time is enough", async () => {
  for (const [name, event, answer] of [['pre-invocation', EVENTS['pre-invocation'], injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`)], ['pre-invocation', LATER_CALL, injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`)], ['stop', EVENTS.stop, { decision: 'continue', reason: stopInstruction(COMMAND) }]]) {
    const { io } = reaching();
    const neverAnswers = () => new Promise(() => {});
    let writes = 0;
    const change = async (_member, changeOf) => { writes += 1; return changeOf(undefined); };
    const members = memberRecordOperations({ read: neverAnswers, readOwn: neverAnswers, change }, { clock: virtualClock(START), harnessLives: async () => 'alive' });
    const port = { ...members, startRun: neverAnswers, members: neverAnswers };
    const { stdout } = await endedOrStillWaiting(agyHook(name, { env, input: JSON.stringify(event), io: { ...io, port: async () => port, board: async () => ({ ...await io.board(), port }) } }));
    assert.deepEqual([writes, JSON.parse(stdout)], [1, answer], name);
  }
});

test('A14 a new conversation id in the same process is told again with brief and receiver, and calls startRun with the new conversation id and same process holder', async () => {
  const reaches = reaching({ present: false, files: {} });
  const first = await run('session-start', EVENTS['session-start'], reaches);
  assert.deepEqual(JSON.parse(first.stdout), injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`));

  const nextConversation = 'conversation-2';
  const nextReaches = reaching({ present: true, presentFor: CONVERSATION, presentIn: AGY_PROCESS, files: {} });
  const nextEvent = eventOf('SessionStart', { conversationId: nextConversation, rootConversationId: nextConversation });
  const second = await run('session-start', nextEvent, nextReaches);
  assert.deepEqual([JSON.parse(second.stdout), second.stderr], [injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`), '']);
  assert.ok(nextReaches.calls.some(([call, member, session, opts]) => call === 'startRun' && member === critic.toString() && session === nextConversation && opts === JSON.stringify({ holder: AGY_PROCESS, keptForItsHolder: true, prompted: true })));
});

test('A14b the same conversation id under a new process is told again even when the told-record from the previous process exists in the conversation folder', async () => {
  const sharedFiles = { '/transcript': typed(1) };
  const firstRun = reaching({ present: false, harnessProcess: AGY_PROCESS, files: sharedFiles });
  const first = await run('pre-invocation', EVENTS['pre-invocation'], firstRun);
  assert.deepEqual(JSON.parse(first.stdout), injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`));

  // Same conversation, same folder (with told-record from AGY_PROCESS), taken up by a prompt in a new process AGY_PROCESS_2
  sharedFiles['/transcript'] = typed(2);
  const secondRun = reaching({ present: false, harnessProcess: AGY_PROCESS_2, files: sharedFiles });
  const second = await run('pre-invocation', EVENTS['pre-invocation'], secondRun);
  assert.deepEqual([JSON.parse(second.stdout), second.stderr], [injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`), '']);
  assert.ok(secondRun.calls.some(([call, member, session, opts]) => call === 'startRun' && member === critic.toString() && session === CONVERSATION && opts === JSON.stringify({ holder: AGY_PROCESS_2, keptForItsHolder: true, prompted: true })));
});

/** A conversation whose one typed prompt was answered in a turn that began at its first step, as its hooks leave it, `more` steps after it. */
const answeredOnce = (...more) => ({
  '/transcript': `${[{ type: 'USER_INPUT', content: 'prompt' }, { type: 'PLANNER_RESPONSE', content: 'done' }, ...more].map((step, index) => JSON.stringify({ step_index: index, ...step })).join('\n')}\n`,
  '/artifacts/scratch/agent-board-turn-starts.json': '[0]',
});

const ANOTHER_RECEIVER = '01JDQ0000000000000000R0009';
/** The steps of a conversation whose agent started its receiver in the background, and, where it `ended`, of the turn its end began. */
const receiverStarted = ({ ended = false } = {}) => [
  { source: 'MODEL', type: 'RUN_COMMAND', content: `Tool is running as a background task with task id: the-run/task-3\nTask Description: ${COMMAND}\nTask logs are available at: file:///logs` },
  ...(ended ? [{ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Task id "the-run/task-3" finished with result: OK' }] : []),
];
const KEPT_BY_HOOKS = '/artifacts/scratch/agent-board-kept-by-hooks.json';
const runOf = ({ host, pid, startedAt }) => `${CONVERSATION}@${host}:${pid}:${startedAt}`;
/** What a conversation keeps once `run` met it with no receiver, asked for one and saw its agent start it, `armed` being attached since. */
const toldIn = (run, armed) => ({ briefed: true, told: { 'session-start': { armed: null, prompts: 0 } }, seen: { run, inherited: null, task: 'the-run/task-3', armed, before: null } });
/** The files of a conversation told in `harness`'s run to start its receiver, which its agent did, by the steps of its transcript since. */
const toldAndStarted = (steps, harness = AGY_PROCESS, armed = null) => ({ ...answeredOnce(...steps), [KEPT_BY_HOOKS]: JSON.stringify(toldIn(runOf(harness), armed)) });
/** The same where the receiver attached as `RECEIVER_A` and its end is on the member's record. */
const endedAfter = (...steps) => ({ present: true, attached: false, ended: true, armed: RECEIVER_A, files: toldAndStarted(steps, AGY_PROCESS, RECEIVER_A) });
const SENT_BACK = { decision: 'continue', reason: stopInstruction(COMMAND) };
const FAILED = eventOf('Stop', { continuationActive: false, fullyIdle: true, error: 'the model request failed' });

test('REACH6 a later model call asks for the receiver whose end is recorded, lets the agent go on with its work, and records nobody as prompted', async () => {
  const reaches = reaching(endedAfter(...receiverStarted(), { type: 'USER_INPUT', content: 'typed into the turn' }));
  const { stdout, stderr } = await run('pre-invocation', LATER_CALL, reaches);
  assert.deepEqual([JSON.parse(stdout), stderr], [injected(startInstruction(COMMAND)), '']);
  assert.deepEqual(reaches.calls.filter(([call]) => call === 'startRun'), []);
});

test("REACH7 a turn's end with the notice of its receiver's end still to come answers {}, and the end of a turn that failed sends the agent back", async () => {
  assert.deepEqual(await run('stop', EVENTS.stop, reaching(endedAfter(...receiverStarted()))), { stdout: '{}', stderr: '' });
  assert.deepEqual(await run('stop', { ...EVENTS.stop, error: '' }, reaching(endedAfter(...receiverStarted()))), { stdout: '{}', stderr: '' });
  const { stdout, stderr } = await run('stop', FAILED, reaching(endedAfter(...receiverStarted())));
  assert.deepEqual([JSON.parse(stdout), stderr], [SENT_BACK, '']);
});

test("REACH7 a receiver whose end is recorded while the turn's filing starts is seen at the end of a turn that failed, and the agent sent back", async () => {
  let record;
  const store = { read: async () => record, readOwn: async () => record, change: async (_member, changeOf) => { record = await changeOf(record); return record; } };
  const members = memberRecordOperations(store, { clock: virtualClock(START), harnessLives: async () => 'alive' });
  const its = { session: SessionId.parse(CONVERSATION), waiter: BoardId.parse(RECEIVER_A) };
  await members.recordBaseline(critic, { kind: 'waiter-armed', ...its, at: START - 1_000, until: START + 60_000, harness: AGY_PROCESS });
  const { io } = reaching({ files: toldAndStarted(receiverStarted(), AGY_PROCESS, RECEIVER_A) });
  const detach = async () => { await members.recordBaseline(critic, { kind: 'waiter-ended', ...its, at: START }); return { serving: true }; };
  const { stdout, stderr } = await agyHook('stop', { env, input: JSON.stringify(FAILED), io: { ...io, port: async () => members, board: async () => ({ ...await io.board(), port: members }), detach } });
  assert.deepEqual([JSON.parse(stdout), stderr], [SENT_BACK, '']);
});

test("a turn's end whose filing is slow to start still has the board's whole wait to ask for a receiver in", async () => {
  const { io } = reaching();
  const clock = steppedClock(START);
  const detach = async () => { clock.advance(STEP_WAIT_MS); return { serving: true }; };
  const boardThatTakesAMoment = async () => { clock.advance(1); await otherWorkFirst(); return io.board(); };
  const { stdout, gaveUp } = await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: { ...io, clock, detach, board: boardThatTakesAMoment } });
  assert.deepEqual([JSON.parse(stdout), gaveUp], [SENT_BACK, undefined]);
});

test("REACH12 the call a turn's end sends the agent back to carries no second request, after an answer in plain text and after a failed call", async () => {
  const answeredInText = endedAfter(...receiverStarted({ ended: true }), { source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(messageSaying('hi'), { reader: critic }) }, { type: 'PLANNER_RESPONSE', content: 'thanks' });
  for (const [why, event, reaches] of [['answered in plain text', EVENTS.stop, reaching(answeredInText)], ['a failed call', FAILED, reaching(endedAfter(...receiverStarted()))]]) {
    assert.deepEqual(JSON.parse((await run('stop', event, reaches)).stdout), SENT_BACK, why);
    assert.deepEqual(await run('pre-invocation', LATER_CALL, reaches), { stdout: '{}', stderr: '' }, why);
  }
});

test('REACH13 a hook that cannot read its agy process asks for no receiver while one runs, late to renew, and neither does the next that can', async () => {
  const reaches = reaching({ present: true, attached: false, armed: RECEIVER_A, files: toldAndStarted(receiverStarted(), AGY_PROCESS, RECEIVER_A) });
  const unread = { ...reaches, io: { ...reaches.io, harnessProcess: async () => undefined } };
  assert.deepEqual([await decisionOf(unread), await decisionOf(reaches)], ['{}', '{}']);
});

test('REACH9 a hook that asks for nothing keeps what it saw for the next one, whichever hook it is', async () => {
  const [first, second] = [receiverStarted(), receiverStarted().map((step) => ({ ...step, content: step.content.replace('task-3', 'task-4') }))];
  for (const [name, event] of [['pre-invocation', LATER_CALL], ['stop', EVENTS.stop]]) {
    const files = toldAndStarted(first);
    assert.deepEqual(await run(name, event, reaching({ present: true, armed: RECEIVER_A, files })), { stdout: '{}', stderr: '' }, name);
    files['/transcript'] = answeredOnce(...first, ...second)['/transcript'];
    assert.deepEqual(await run('pre-invocation', LATER_CALL, reaching({ present: true, attached: false, ended: true, armed: RECEIVER_A, files })), { stdout: '{}', stderr: '' }, `the call after ${name}`);
  }
});

test("A25 a turn a background command's end began in a conversation whose receiver stands by for another of its process claims nothing for it and asks for no receiver, at its first model call and at its end", async () => {
  const reaches = reaching({ present: true, presentFor: 'conversation-2', armed: ANOTHER_RECEIVER, files: toldAndStarted(receiverStarted()) });
  for (const name of ['pre-invocation', 'stop']) assert.deepEqual(await run(name, EVENTS[name], reaches), { stdout: '{}', stderr: '' }, name);
  assert.deepEqual(reaches.calls.filter(([call]) => call === 'startRun'), []);
});

test('A25 a conversation is asked for a receiver while another of its process serves where its own has ended, and where the one its transcript shows was started in an earlier agy process', async () => {
  for (const [why, files] of Object.entries({ ended: toldAndStarted(receiverStarted({ ended: true })), 'of an earlier process': toldAndStarted(receiverStarted(), AGY_PROCESS_2) })) {
    const reaches = reaching({ present: true, presentFor: 'conversation-2', armed: ANOTHER_RECEIVER, files });
    const { stdout } = await run('stop', EVENTS.stop, reaches);
    assert.equal(JSON.parse(stdout).decision, 'continue', why);
  }
});

test("A25 a turn a background command's end began in the conversation last prompted of its process, as where its receiver was retired, asks for a receiver", async () => {
  const { stdout } = await run('pre-invocation', EVENTS['pre-invocation'], reaching({ present: false, files: answeredOnce() }));
  assert.deepEqual(JSON.parse(stdout), injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`));
});

test('A25 a conversation its user goes back to and types into is recorded as prompted again, and asks for its receiver', async () => {
  const reaches = reaching({ present: true, presentFor: 'conversation-2', files: answeredOnce({ type: 'USER_INPUT', content: 'back again' }) });
  const { stdout } = await run('pre-invocation', EVENTS['pre-invocation'], reaches);
  assert.deepEqual(JSON.parse(stdout), injected(`${BRIEF}\n\n${startInstruction(COMMAND)}`));
  assert.deepEqual(reaches.calls.filter(([call]) => call === 'startRun'), [['startRun', critic.toString(), CONVERSATION, JSON.stringify({ holder: AGY_PROCESS, keptForItsHolder: true, prompted: true })]]);
});

const ATTACHED_RECORD = '/artifacts/scratch/agent-board-attached-receiver.json';

test('ATTACH5 board-agy-hook reads agent-board-attached-receiver.json when another conversation holds the member record, degrades on ENOENT or corrupt JSON, and still makes one board op per hook', async () => {
  // Conversation had RECEIVER_A attached, failed-turn-end asked for a receiver (told['failed-turn-end'].armed = RECEIVER_A),
  // replacement RECEIVER_B attached (written to ATTACHED_RECORD), conversation-2 took the member record (ANOTHER_RECEIVER),
  // and RECEIVER_B ended with no message (runs: false, prompts unchanged).
  const kept = {
    briefed: true,
    told: { 'failed-turn-end': { armed: RECEIVER_A, prompts: 1 } },
    seen: { run: runOf(AGY_PROCESS), inherited: null, task: 'the-run/task-3', armed: RECEIVER_A, before: null },
  };
  const files = {
    ...answeredOnce(...receiverStarted({ ended: true })),
    [KEPT_BY_HOOKS]: JSON.stringify(kept),
    [ATTACHED_RECORD]: JSON.stringify({ receiver: RECEIVER_B }),
  };
  const reaches = reaching({ present: true, presentFor: 'conversation-2', armed: ANOTHER_RECEIVER, files });
  const { stdout, stderr } = await run('stop', FAILED, reaches);
  assert.deepEqual([JSON.parse(stdout), stderr], [SENT_BACK, '']);
  assert.equal(reaches.calls.filter(([call]) => call === 'ownPresence').length, 1);

  // Corrupt JSON degrades cleanly to undefined (same as ENOENT): does not throw, falls back to kept armed (RECEIVER_A -> held back).
  const corrupt = reaching({ present: true, presentFor: 'conversation-2', armed: ANOTHER_RECEIVER, files: { ...files, [ATTACHED_RECORD]: '{not json' } });
  assert.deepEqual(await run('stop', FAILED, corrupt), { stdout: '{}', stderr: '' });
});
