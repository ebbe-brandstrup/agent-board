import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { runSingleCommand } from '../src/command.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { RECEIVE } from '../src/receiver/commands.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { virtualClock } from './clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';

const critic = MemberId.parse('run/critic');
const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: MemberId.parse('run/builder'), thread: id, text, verifiedBy: 'credential' };
};

const SESSION = 'claude-session-1';

/**
 * What `board-receive` reaches, around a board in memory whose reads fail with an error that is not
 * a refusal, so none is read, and whose record shows the messages in `handed` handed to the session `SESSION`.
 */
function ioWhoseReadsFail(unread, { prompt, handed = [], event = { session_id: SESSION }, wakeInterval = 1000, wokenAt }) {
  const armed = [];
  const wakes = [];
  const recorded = new Set(handed.map((message) => `${SESSION}/${message.id}`));
  let time = 0;
  const port = {
    markRead: async () => { throw new Error('disk on fire'); },
    facts: async () => ({ delivered: new Date(time).toISOString() }),
    armReceiver: async (member, receiver) => { armed.push(receiver); },
    armedReceiver: async () => armed.at(-1),
    heartbeat: async () => ({ until: new Date(time).toISOString() }),
    startRun: async (member, session) => {
      for (const key of [...recorded]) if (key.startsWith(`${session}/`)) recorded.delete(key);
    },
    commitWake: async (member, { session, ids, at }) => {
      if (ids.some((id) => recorded.has(`${session}/${id}`))) return false;
      for (const id of ids) recorded.add(`${session}/${id}`);
      wakes.push(at);
      return true;
    },
    nextUnread: async (member, { session, timeout, except = [] }) => {
      const next = unread.find(({ id }) => !recorded.has(`${session}/${id}`) && !except.map(String).includes(id.toString()));
      if (next === undefined) {
        time += timeout;
        await setImmediate();
      }
      return next;
    },
    unreadCount: async (member, session) => unread.filter(({ id }) => !recorded.has(`${session}/${id}`)).length,
    lastWake: async () => wakes.at(-1) ?? wokenAt,
  };
  const io = {
    board: async () => ({ port, wakeInterval, timing: timingOf(undefined, virtualClock()) }),
    port: async () => port,
    readStdin: async () => JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, ...event }),
    receiverEffects: () => ({ now: () => time, sleep: async (ms) => { time += ms; await setImmediate(); }, sessionEnded: () => false, stopped: () => false }),
  };
  return { io, armed, wakes };
}

test('a receiver whose read step fails with an error that is not a refusal still arms, hands over only what its session was not handed, and reports the error', async () => {
  const [inPrompt, after] = [messageSaying('in the prompt'), messageSaying('after it')];
  const { io, armed } = ioWhoseReadsFail([inPrompt, after], { prompt: `woken by ${framed(inPrompt, { reader: critic })}`, handed: [inPrompt] });
  const { exitCode, value, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io, { forHarness: true });
  assert.equal(armed.length, 1);
  assert.deepEqual([exitCode, value.handedOver, value.ended], [2, [after.id.toString()], 'handed-over']);
  assert.deepEqual([value.read, value.queued, value.refused, value.readFailed], [[], [], [], 'disk on fire']);
  assert.ok(stderr.includes(`Message ${after.id} `));
});

test("a claude receiver whose event carries no session id fails as a hook does, arming nothing", async () => {
  for (const event of [{}, { session_id: 'not/a/session' }]) {
    const { io, armed } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '', event });
    const { exitCode, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io, { forHarness: true });
    assert.deepEqual([exitCode, armed.length], [1, 0], JSON.stringify(event));
    assert.match(stderr, /session/);
  }
});

test('a claude receiver armed by a SessionStart that takes the session up in a new process is handed again what the session never read, and one armed by a compaction is not', async () => {
  const lost = messageSaying('lost with its process');
  const receiveAt = async (source) => {
    const { io } = ioWhoseReadsFail([lost], { prompt: '', handed: [lost], event: { session_id: SESSION, hook_event_name: 'SessionStart', source } });
    return runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude', '--timeout', '1000'], io, { forHarness: true });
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
    return runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'pi', '--session', SESSION, '--session-start', reason, '--timeout', '1000'], io, { forHarness: true });
  };
  const started = await receiveAt('startup');
  assert.deepEqual([started.exitCode, started.value.handedOver], [0, [lost.id.toString()]]);
  const reloaded = await receiveAt('reload');
  assert.deepEqual([reloaded.exitCode, reloaded.value.handedOver, reloaded.value.ended], [0, [], 'timeout']);
});

test('a receiver given --session-start where its row reads the run from its event fails as a hook does, arming nothing', async () => {
  const { io, armed } = ioWhoseReadsFail([messageSaying('waiting')], { prompt: '', event: { session_id: SESSION, hook_event_name: 'SessionStart', source: 'startup' } });
  const { exitCode, stderr } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude', '--session-start', 'startup'], io, { forHarness: true });
  assert.deepEqual([exitCode, armed.length], [1, 0]);
  assert.match(stderr, /takes no --session-start/);
});

test("a receiver keeps the board's configured wake interval since the member's last wake before it wakes its session", async () => {
  const waiting = messageSaying('waiting');
  const { io, wakes } = ioWhoseReadsFail([waiting], { prompt: '', wakeInterval: 7000, wokenAt: 0 });
  const { exitCode, value } = await runSingleCommand('board-receive', RECEIVE, ['--as', 'run/critic', '--harness', 'claude'], io, { forHarness: true });
  assert.deepEqual([exitCode, value.handedOver, wakes], [2, [waiting.id.toString()], [7000]]);
});
