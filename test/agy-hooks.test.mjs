import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { agyHook } from '../src/agy/hooks.mjs';
import { receiverCommand, stopInstruction } from '../src/agy/receiver-command.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { memberRecordOperations } from '../src/member-records.mjs';
import { armedWaiter, RECEIVER_WALK } from '../src/receiver/receiver-walk.mjs';
import { receiverAnswers } from '../src/receiver/receiver.mjs';
import { answeredWalk } from '../src/walk.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { keptHeld } from './support/values/receiver/kept-reads.mjs';
import { virtualClock } from './support/values/clock.mjs';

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
function reaching({ present = false, presentFor = CONVERSATION, presentIn = AGY_PROCESS, armed, refusal, files = { '/transcript': typed(1) }, unwritable = false, markRead = () => ({ recorded: true }) } = {}) {
  const calls = [];
  const fail = () => { if (refusal !== undefined) throw refusal; };
  const answers = {
    ownPresence: () => ({ present, ...(present ? { session: presentFor, harness: presentIn } : {}), ...(armed === undefined ? {} : { receiver: BoardId.parse(armed) }) }),
    markRead,
  };
  const operation = (name) => async (...args) => {
    calls.push([name, ...args.map(asRecorded)]);
    fail();
    return answers[name]?.();
  };
  const isAnOperation = (name) => typeof name === 'string' && name !== 'then';
  const port = new Proxy({}, { get: (_, name) => (isAnOperation(name) ? operation(name) : undefined) });
  const io = {
    board: async () => { calls.push(['open']); return { port, timing: { clock: virtualClock(START), leases: { turn: TURN_LEASE } } }; },
    port: async () => { calls.push(['open']); return port; },
    keptReads: async () => keptHeld(),
    clock: CLOCK,
    readFile: async (file) => {
      if (files[file] !== undefined) return files[file];
      throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    },
    writeFile: async (file, text) => {
      if (unwritable) throw Object.assign(new Error(`EACCES: ${file}`), { code: 'EACCES' });
      files[file] = text;
    },
    harnessProcess: async () => AGY_PROCESS,
    eventTime: async () => MADE,
  };
  return { io, calls, files };
}

const run = (name, event, reaches, environment = env) => agyHook(name, { env: environment, input: JSON.stringify(event), io: reaches.io });
const COMMAND = receiverCommand({ pluginRoot: PLUGIN_ROOT, member: critic.toString(), conversationId: CONVERSATION });

const EVENTS = {
  'pre-invocation': eventOf('PreInvocation', { initialNumSteps: 0, invocationNum: 0 }),
  'post-invocation': eventOf('PostInvocation', { initialNumSteps: 0 }),
  stop: eventOf('Stop', { continuationActive: false, fullyIdle: true }),
};

test('without BOARD_MEMBER each hook answers `{}`, opens no board and reports nothing', async () => {
  for (const [name, event] of Object.entries(EVENTS)) {
    for (const environment of [{ PLUGIN_ROOT }, { PLUGIN_ROOT, BOARD_MEMBER: '' }]) {
      const reaches = reaching();
      assert.deepEqual(await run(name, event, reaches, environment), { stdout: '{}', stderr: '' }, name);
      assert.deepEqual(reaches.calls, [], name);
    }
  }
});

test('with a board that refuses, each hook answers its event\'s valid shape and reports the refusal on standard error', async () => {
  const framedStep = JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(messageSaying('hi'), { reader: critic }) });
  const events = { 'post-invocation': eventOf('PostInvocation', { initialNumSteps: 1 }), stop: EVENTS.stop };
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

test('a model call whose read the board never answers ends by its row\'s bound, says it gave up, and keeps the read', async () => {
  const shown = messageSaying('hi');
  const framedStep = JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(shown, { reader: critic }) });
  const reaches = reaching({ files: { '/transcript': `${framedStep}\n` }, markRead: () => new Promise(() => {}) });
  const startedAt = CLOCK.now();
  const answered = await run('post-invocation', eventOf('PostInvocation', { initialNumSteps: 1 }), reaches);
  assert.deepEqual([answered.stdout, answered.gaveUp, CLOCK.now() - startedAt], ['{}', true, HARNESS_ROWS.agy.readWithin]);
  assert.match(answered.stderr, new RegExp(`${shown.id} kept on this machine`));
});

test('a hook whose event is not a JSON object with its conversation, or whose board fails with an error that is no refusal, still answers `{}`', async () => {
  for (const name of Object.keys(EVENTS)) {
    for (const input of ['', 'not json', '[]', '{"conversationId":"c"}']) {
      const { stdout, stderr } = await agyHook(name, { env, input, io: reaching().io });
      assert.deepEqual([stdout, stderr === ''], ['{}', false], `${name} ${input}`);
    }
  }
  const fault = async () => { throw new TypeError('a fault'); };
  const broken = { board: fault, port: fault, readFile: async () => '', writeFile: async () => {}, harnessProcess: async () => AGY_PROCESS, eventTime: async () => MADE };
  assert.deepEqual(await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: broken }), { stdout: '{}', stderr: 'board-agy-hook stop: its turn event was not recorded: a fault\nboard-agy-hook stop: a fault\n' });
});

test('an unknown hook name is refused, and answers nothing a hook would', async () => {
  await assert.rejects(agyHook('start', { env, input: '{}', io: reaching().io }), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation');
});

test('Stop sends the agent back with the instruction naming the receiver command where the member is not present', async () => {
  const reaches = reaching({ present: false });
  const { stdout, stderr } = await run('stop', EVENTS.stop, reaches);
  assert.deepEqual([JSON.parse(stdout), stderr], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, '']);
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

test('Stop sends the agent back once, and again only after a receiver of the member was armed or a prompt typed since', async () => {
  const reaches = reaching({ armed: RECEIVER_A });
  const sendBack = JSON.stringify({ decision: 'continue', reason: stopInstruction(COMMAND) });
  assert.equal(await decisionOf(reaches), sendBack);
  assert.equal(await decisionOf(reaches), '{}', 'nothing changed since the agent was sent back');
  assert.equal(await decisionOf(reaching({ armed: RECEIVER_B, files: reaches.files })), sendBack, 'a receiver was armed since');
  assert.equal(await decisionOf(reaching({ armed: RECEIVER_B, files: reaches.files })), '{}');
  reaches.files['/transcript'] = typed(2);
  assert.equal(await decisionOf(reaching({ armed: RECEIVER_B, files: reaches.files })), sendBack, 'a prompt was typed since');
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

test("a hook whose turn event cannot be recorded, as for a conversation id that is no session, reports why and still answers its event", async () => {
  const shown = messageSaying('shown');
  const transcript = `${JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(shown, { reader: critic }) })}\n`;
  const reaches = reaching({ files: { '/transcript': transcript } });
  const { stdout, stderr } = await run('post-invocation', eventOf('PostInvocation', { conversationId: 'a.b', rootConversationId: 'a.b', initialNumSteps: 1 }), reaches);
  assert.deepEqual([stdout, reaches.calls.filter(([call]) => call !== 'open')], ['{}', [['markRead', shown.id.toString(), 'run/critic']]]);
  assert.match(stderr, /^board-agy-hook post-invocation: its turn event was not recorded: a session id is/);
});

test("each hook records the turn event of the hook it is run as, whether or not its event names itself", async () => {
  const meanings = { 'pre-invocation': 'turn-started', 'post-invocation': 'in-turn', stop: 'turn-ended' };
  for (const [name, kind] of Object.entries(meanings)) {
    const reaches = reaching();
    await run(name, { ...EVENTS[name], hookEventName: undefined }, reaches);
    assert.deepEqual(reaches.calls.slice(0, 2), [['open'], ['recordLayer', 'run/critic', JSON.stringify({ kind, session: CONVERSATION, at: MADE, turnLease: TURN_LEASE, harness: AGY_PROCESS })]], name);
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

test("a Stop records the turn's end, then reads the member's presence and its armed receiver in one read of its own record, so they are of one state of it as its last write left it", async () => {
  const reaches = reaching({ files: { '/transcript': typed(1) } });
  await decisionOf(reaches);
  const turnEnded = JSON.stringify({ kind: 'turn-ended', session: CONVERSATION, at: MADE, turnLease: TURN_LEASE, harness: AGY_PROCESS });
  assert.deepEqual(reaches.calls, [['open'], ['recordLayer', critic.toString(), turnEnded], ['open'], ['ownPresence', critic.toString()]]);
});

test('a model call whose transcript cannot be read still records its turn, and reports why it read nothing', async () => {
  const reaches = reaching({ files: {} });
  const { stdout, stderr } = await run('post-invocation', eventOf('PostInvocation', { initialNumSteps: 1 }), reaches);
  assert.ok(reaches.calls.some(([call]) => call === 'recordLayer'), 'the turn was recorded');
  assert.deepEqual([stdout, /transcript/.test(stderr)], ['{}', true], stderr);
});
