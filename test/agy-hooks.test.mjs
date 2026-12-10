import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { agyHook } from '../src/agy/hooks.mjs';
import { receiverCommand, stopInstruction } from '../src/agy/receiver-command.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { systemClock } from '../src/system-clock.mjs';

const critic = MemberId.parse('run/critic');
const PLUGIN_ROOT = '/plugins/agent-board';
const env = { BOARD_MEMBER: critic.toString(), PLUGIN_ROOT };
const CONVERSATION = 'conversation-1';
const eventOf = (name, fields = {}) => ({ conversationId: CONVERSATION, rootConversationId: CONVERSATION, transcriptPath: '/transcript', hookEventName: name, ...fields });
const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: MemberId.parse('run/builder'), thread: id, text, verifiedBy: 'credential' };
};

/** What the hooks reach: a board whose answers and reads are the ones given, and a transcript file system with the files given. */
function reaching({ present = false, refusal, files = {} } = {}) {
  const calls = [];
  const fail = () => { if (refusal !== undefined) throw refusal; };
  const port = {
    present: async (member) => { calls.push(['present', member.toString()]); fail(); return present; },
    markRead: async (id, reader) => { calls.push(['markRead', id.toString(), reader.toString()]); fail(); return { recorded: true }; },
  };
  const io = {
    port: async () => { calls.push(['open']); return port; },
    readFile: async (file) => files[file] ?? assert.fail(`no file ${file}`),
  };
  return { io, calls };
}

const run = (name, event, reaches, environment = env) => agyHook(name, { env: environment, input: JSON.stringify(event), io: reaches.io });
const COMMAND = receiverCommand({ pluginRoot: PLUGIN_ROOT, member: critic.toString(), conversationId: CONVERSATION });
const toolCall = (CommandLine, name = 'run_command') => ({ toolCall: { name, args: { CommandLine } } });

const NOTHING = { 'post-invocation': '{}', stop: '{}', 'pre-tool-use': '' };
const EVENTS = {
  'post-invocation': eventOf('PostInvocation', { initialNumSteps: 0 }),
  stop: eventOf('Stop', { continuationActive: false, fullyIdle: true }),
  'pre-tool-use': eventOf('PreToolUse', toolCall(COMMAND)),
};

test('without BOARD_MEMBER each hook answers its nothing, opens no board and reports nothing', async () => {
  for (const [name, event] of Object.entries(EVENTS)) {
    for (const environment of [{ PLUGIN_ROOT }, { PLUGIN_ROOT, BOARD_MEMBER: '' }]) {
      const reaches = reaching();
      assert.deepEqual(await run(name, event, reaches, environment), { stdout: NOTHING[name], stderr: '' }, name);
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
    assert.ok(reaches.calls.some(([call]) => call === 'present' || call === 'markRead'), `${name} reached the board`);
  }
});

test('a hook whose event is not a JSON object with its conversation, or whose board fails with an error that is no refusal, still answers its nothing', async () => {
  for (const [name, nothing] of Object.entries(NOTHING)) {
    for (const input of ['', 'not json', '[]', '{"conversationId":"c"}']) {
      const { stdout, stderr } = await agyHook(name, { env, input, io: reaching().io });
      assert.deepEqual([stdout, stderr === ''], [nothing, false], `${name} ${input}`);
    }
  }
  const broken = { port: async () => { throw new TypeError('a fault'); }, readFile: async () => '' };
  assert.deepEqual(await agyHook('stop', { env, input: JSON.stringify(EVENTS.stop), io: broken }), { stdout: '{}', stderr: 'board-agy-hook stop: a fault\n' });
});

test('an unknown hook name is refused, and answers nothing a hook would', async () => {
  await assert.rejects(agyHook('start', { env, input: '{}', io: reaching().io }), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation');
});

test('Stop sends the agent back with the instruction naming the receiver command where the member is not present', async () => {
  const reaches = reaching({ present: false });
  const { stdout, stderr } = await run('stop', EVENTS.stop, reaches);
  assert.deepEqual([JSON.parse(stdout), stderr], [{ decision: 'continue', reason: stopInstruction(COMMAND) }, '']);
  assert.deepEqual(reaches.calls, [['open'], ['present', 'run/critic']]);
});

test('Stop answers {} where the member is present, and sends the agent back where it is not, though it was sent back this turn', async () => {
  assert.equal((await run('stop', EVENTS.stop, reaching({ present: true }))).stdout, '{}');
  const again = await run('stop', eventOf('Stop', { continuationActive: true, fullyIdle: false }), reaching({ present: false }));
  assert.equal(JSON.parse(again.stdout).decision, 'continue');
});

test('Stop without the plugin\'s folder answers {} and says why, as it cannot name the receiver command', async () => {
  const { stdout, stderr } = await run('stop', EVENTS.stop, reaching(), { BOARD_MEMBER: 'run/critic' });
  assert.equal(stdout, '{}');
  assert.match(stderr, /PLUGIN_ROOT/);
});

test('every hook in a subagent\'s conversation answers its nothing and opens no board', async () => {
  for (const [name, event] of Object.entries(EVENTS)) {
    const reaches = reaching();
    assert.deepEqual(await run(name, { ...event, conversationId: 'a-subagent' }, reaches), { stdout: NOTHING[name], stderr: '' }, name);
    assert.deepEqual(reaches.calls, [], name);
  }
});

test('PostInvocation marks read, as the member, each message framed in the steps the model call newly showed, and answers {}', async () => {
  const [seen, newly] = [messageSaying('already shown'), messageSaying('new')];
  const step = (index, type, content) => JSON.stringify({ step_index: index, source: 'MODEL', type, content });
  const transcript = [step(0, 'SYSTEM_MESSAGE', framed(seen, { reader: critic })), step(1, 'PLANNER_RESPONSE', 'ok'), step(2, 'SYSTEM_MESSAGE', framed(newly, { reader: critic }))].join('\n') + '\n';
  const reaches = reaching({ files: { '/transcript': transcript } });
  assert.deepEqual(await run('post-invocation', eventOf('PostInvocation', { initialNumSteps: 3 }), reaches), { stdout: '{}', stderr: '' });
  assert.deepEqual(reaches.calls, [['open'], ['markRead', newly.id.toString(), 'run/critic']]);
});

test('PreToolUse allows the exact receiver command of its own conversation, and nothing else', async () => {
  const allowed = await run('pre-tool-use', eventOf('PreToolUse', toolCall(COMMAND)), reaching());
  assert.deepEqual([JSON.parse(allowed.stdout), allowed.stderr], [{ decision: 'allow' }, '']);
  const refused = {
    'the same line with something appended': toolCall(`${COMMAND}; anything`),
    'the same line with a command before it': toolCall(`anything; ${COMMAND}`),
    'the same line with a trailing space': toolCall(`${COMMAND} `),
    'another conversation\'s receiver': toolCall(receiverCommand({ pluginRoot: PLUGIN_ROOT, member: 'run/critic', conversationId: 'conversation-2' })),
    'another member\'s receiver': toolCall(receiverCommand({ pluginRoot: PLUGIN_ROOT, member: 'run/builder', conversationId: CONVERSATION })),
    'another plugin folder\'s receiver': toolCall(receiverCommand({ pluginRoot: '/elsewhere', member: 'run/critic', conversationId: CONVERSATION })),
    'a command that is no receiver': toolCall('ls'),
    'the receiver command run by another tool': toolCall(COMMAND, 'write_to_file'),
    'a call with no command': { toolCall: { name: 'run_command', args: {} } },
    'an event with no tool call': {},
  };
  for (const [name, fields] of Object.entries(refused)) {
    assert.deepEqual(await run('pre-tool-use', eventOf('PreToolUse', fields), reaching()), { stdout: '', stderr: '' }, name);
  }
});

test('PreToolUse never opens a board', async () => {
  const reaches = reaching();
  await run('pre-tool-use', EVENTS['pre-tool-use'], reaches);
  assert.deepEqual(reaches.calls, []);
});
