import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { runSingleCommand } from '../src/command.mjs';
import { timingOf } from '../src/timing.mjs';
import { READ } from '../src/receiver/commands.mjs';
import { askedForKept, readWhatWasShown } from '../src/receiver/read-door.mjs';
import { GIVEN_UP, STEP_WAIT_MS, byDeadline, stepDeadline } from '../src/receiver/step-wait.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { harnessEvent, recordingOf } from './support/values/harness-events.mjs';
import { keptHeld } from './support/values/receiver/kept-reads.mjs';

const clock = virtualClock();

/** A promise a case settles itself, as a board answering late. */
function answeredLater() {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...settle };
}

test('work done by the deadline gives its value, and its failure before it is thrown', async () => {
  assert.deepEqual(await byDeadline(Promise.resolve(7), clock.now() + 1000, clock), { value: 7 });
  await assert.rejects(byDeadline(Promise.reject(new Error('refused')), clock.now() + 1000, clock), /refused/);
});

test('work given up on at the deadline that fails later ends nothing', async () => {
  const late = answeredLater();
  assert.deepEqual(await byDeadline(late.promise, clock.now() + 1000, clock), { late: true });
  late.reject(new Error('the connection closed long after'));
  await new Promise((resolve) => setImmediate(resolve));
});

/** What a door's process takes to start and write its answer, beside its wait: a Codex `Interrupt` door took 3.08 s in all with a 2.5 s wait, on a machine running the gate. */
const PROCESS_START_MS = 1_000;

/** Each hook in the shipped hooks files whose command waits on the board in a step, a read step or the state door's record, with its harness and its `timeout`, in seconds. */
const WAITING_HOOKS = [['claude', 'plugins/claude/hooks/hooks.json'], ['codex', 'plugins/codex/hooks.json'], ['agy', 'plugins/agy/hooks.json']].flatMap(([harness, file]) => {
  const shipped = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  const events = harness === 'agy' ? shipped['agent-board'] : shipped.hooks;
  return Object.values(events).flat().flatMap((entry) => entry.hooks ?? [entry]).filter(({ command }) => /board-read\.mjs|board-state\.mjs|board-agy-hook/.test(command)).map(({ command, timeout }) => ({ harness, timeout, waits: Math.min(STEP_WAIT_MS, Number(/--timeout (\d+)/.exec(command)?.[1] ?? Infinity)) }));
});

test("the step's bound is under the timeout of every shipped hook that waits on the board, with its process's start, so the harness never ends the door before it tells its user why", () => {
  assert.deepEqual([...new Set(WAITING_HOOKS.map(({ harness }) => harness))], ['claude', 'codex', 'agy']);
  for (const { harness, timeout, waits } of WAITING_HOOKS) assert.ok(waits + PROCESS_START_MS <= timeout * 1000, `${harness}: ${waits} ms and its start in ${timeout} s`);
});

/** A read step of Codex's prompt event showing one framed message, whose ask the board never answers, given `timeout`; resolves to how long it took and what it kept. */
async function neverAnsweredWithin(timeout) {
  const id = BoardId.fresh(clock);
  const kept = keptHeld();
  const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: framed({ id, thread: id, from: MemberId.parse('run/builder'), text: 'hi', verifiedBy: 'credential' }, { reader: MemberId.parse('run/critic') }) });
  const port = { markRead: () => new Promise(() => {}) };
  const startedAt = clock.now();
  const outcome = await readWhatWasShown({ reachPort: async () => port, member: MemberId.parse('run/critic'), harness: HARNESS_ROWS.codex, input, kept, clock, until: stepDeadline(clock, timeout) });
  return { took: clock.now() - startedAt, kept: outcome.kept, ids: [id.toString()] };
}

test("a read step ends by a door's own timeout where it comes before the step's bound, keeping the read", async () => {
  const { took, kept, ids } = await neverAnsweredWithin(1_000);
  assert.deepEqual([took, kept], [1_000, ids]);
});

test("a read step ends by its bound where a door's own timeout is longer, keeping the read", async () => {
  const { took, kept, ids } = await neverAnsweredWithin(STEP_WAIT_MS * 10);
  assert.deepEqual([took, kept], [STEP_WAIT_MS, ids]);
});

/** When the harness made the event a door is run for, as the door's process started. */
const EVENT_MADE = 1797968924408;

const [critic, builder] = ['run/critic', 'run/builder'].map((id) => MemberId.parse(id));
const messageSaying = (text) => {
  const id = BoardId.fresh(clock);
  return { id, from: builder, thread: id, text, verifiedBy: 'credential' };
};

/** A board that refuses each read in `refusals` with the refusal it holds for the id, and records every other. */
function boardRefusing(refusals = {}) {
  const reads = [];
  const port = {
    markRead: async (id, reader) => {
      const refusal = refusals[id.toString()];
      if (refusal !== undefined) throw refusal;
      reads.push([id.toString(), reader.toString()]);
      return { recorded: true };
    },
  };
  return { port, reads };
}

const claudeEvent = (prompt) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt });
const shownTo = (...messages) => claudeEvent(messages.map((message) => framed(message, { reader: critic })).join('\n'));

test('each message framed in what the session shows is marked read by its member, in order, and nothing is left kept', async () => {
  const [first, second] = [messageSaying('one'), messageSaying('two')];
  const board = boardRefusing();
  const kept = keptHeld();
  const outcome = await readWhatWasShown({ reachPort: async () => board.port, member: critic, kept, clock, harness: HARNESS_ROWS.claude, input: shownTo(first, second) });
  assert.deepEqual(outcome, { read: [first.id.toString(), second.id.toString()], queued: [], refused: [], kept: [] });
  assert.deepEqual([board.reads, await kept.held()], [[[first.id.toString(), 'run/critic'], [second.id.toString(), 'run/critic']], []]);
});

test("a refusal of the board keeps the reads on this machine with the refusal's own words, and the next step asks for them and lets them go", async () => {
  const shown = messageSaying('shown while the board was away');
  const kept = keptHeld();
  const away = { markRead: async () => { throw new BoardRefusal('no-board', 'the server at nats://board closed the connection'); } };
  const first = await readWhatWasShown({ reachPort: async () => away, member: critic, kept, clock, harness: HARNESS_ROWS.claude, input: shownTo(shown) });
  assert.deepEqual([first.kept, first.refusal, await kept.held()], [[shown.id.toString()], { code: 'no-board', message: 'the server at nats://board closed the connection' }, [shown.id.toString()]]);
  const board = boardRefusing();
  const again = await askedForKept({ reachPort: async () => board.port, member: critic, kept, clock, until: clock.now() + 5000 });
  assert.deepEqual([again.read, await kept.held()], [[shown.id.toString()], []]);
});

test('a board that cannot be reached at all keeps the reads, as an error that is no refusal does', async () => {
  const shown = messageSaying('x');
  const kept = keptHeld();
  const outcome = await readWhatWasShown({ reachPort: async () => { throw new Error('disk on fire'); }, member: critic, kept, clock, harness: HARNESS_ROWS.claude, input: shownTo(shown) });
  assert.deepEqual([outcome.kept, outcome.readFailed, await kept.held()], [[shown.id.toString()], 'disk on fire', [shown.id.toString()]]);
});

test("a receiver's steps do not ask again for a kept read whose earlier ask still waits on the board", async () => {
  const shown = messageSaying('asked once');
  const kept = keptHeld();
  await kept.keep([shown.id.toString()]);
  const late = answeredLater();
  let asked = 0;
  const port = { markRead: () => { asked += 1; return late.promise; } };
  const asking = new Set();
  const step = () => askedForKept({ reachPort: async () => port, member: critic, kept, clock, until: clock.now() + 300, asking });
  const [first, second] = [await step(), await step()];
  assert.deepEqual([asked, first.gaveUp, second.kept], [1, true, [shown.id.toString()]]);
  late.resolve({ recorded: true });
  await new Promise((resolve) => setImmediate(resolve));
  const third = await step();
  assert.deepEqual([asked, third.read, await kept.held()], [2, [shown.id.toString()], []]);
});

/** A row that reads its prompt-side text from the transcript its event names, held in `files` by path. */
const transcriptRow = { ...HARNESS_ROWS.pi, read: { by: 'transcript' } };
const agyEvent = (fields) => JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'c', artifactDirectoryPath: '/conversations/c', ...fields });
const transcriptLines = (steps) => steps.map((step) => `${JSON.stringify(step)}\n`).join('');
/** The record of how far the board was told of reads, which the row keeps in the conversation's folder. */
const READ_THROUGH = '/conversations/c/scratch/agent-board-read-through.json';
/** Files held by path, read and written as a door's file effects; a missing one reads as ENOENT. */
const filesHeld = (files) => ({
  readFile: async (path) => {
    if (!Object.hasOwn(files, path)) throw Object.assign(new Error(`no such file ${path}`), { code: 'ENOENT' });
    return files[path];
  },
  writeFile: async (path, text) => { files[path] = text; },
});
const wake = (message) => `<SYSTEM_MESSAGE>\r\n${framed(message, { reader: critic }).replaceAll('\n', '\r\n')}\r\n</SYSTEM_MESSAGE>`;
const twoCalls = (seenBefore, shown) => transcriptLines([
  { step_index: 0, type: 'SYSTEM_MESSAGE', content: wake(seenBefore) },
  { step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok' },
  { step_index: 2, type: 'SYSTEM_MESSAGE', content: wake(shown) },
  { step_index: 3, type: 'PLANNER_RESPONSE' },
]);

test('a read of a transcript the board does not answer is kept, and the record moves on, as the kept reads hold what is still to be asked', async () => {
  const shown = messageSaying('shown to this call');
  const files = { '/transcripts/c.jsonl': twoCalls(messageSaying('before'), shown), [READ_THROUGH]: JSON.stringify({ readThrough: 1 }) };
  const port = { markRead: async () => { throw new Error('the board cannot be reached'); } };
  const kept = keptHeld();
  const outcome = await readWhatWasShown({ reachPort: async () => port, member: critic, kept, clock, harness: transcriptRow, input: agyEvent({ transcriptPath: '/transcripts/c.jsonl', initialNumSteps: 3 }), ...filesHeld(files) });
  assert.deepEqual([outcome.kept, await kept.held(), JSON.parse(files[READ_THROUGH])], [[shown.id.toString()], [shown.id.toString()], { readThrough: 3 }]);
});

/** The harness process `board-read` runs under, as its door reads it. */
const READING_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });

/** What `board-read` reaches: a board that marks every read and records each turn event in `turns`, or fails to with `turnFailure`, and the event on standard input. */
async function readDoorReaching(stdin, { turnFailure, refusals } = {}) {
  const board = boardRefusing(refusals);
  const kept = keptHeld();
  const keptAtTurn = [];
  const turns = [];
  const port = {
    ...board.port,
    recordLayer: async (member, { kind, session, at, harness }) => {
      keptAtTurn.push(await kept.held());
      if (turnFailure !== undefined) throw turnFailure;
      turns.push([member.toString(), kind, session.toString(), at, harness]);
    },
  };
  const io = { readStdin: async () => stdin, keptReads: async () => kept, clock, port: async () => port, board: async () => ({ port, timing: timingOf(undefined, clock) }), harnessProcess: async () => READING_PROCESS, eventTime: async () => EVENT_MADE };
  return { io, reads: board.reads, turns, kept, keptAtTurn };
}

test("board-read records the turn its prompt event starts beside its read, claimed by the harness process it runs under, and a turn event it cannot record, refused or failed, is reported as turnFailed and told to its user, with its read still made", async () => {
  const shown = messageSaying('shown');
  const prompt = framed(shown, { reader: critic });
  const run = (reaches) => runSingleCommand('board-read', READ, ['--as', 'run/critic', '--harness', 'codex'], reaches.io);
  const recorded = await readDoorReaching(harnessEvent('codex', 'UserPromptSubmit', { prompt }));
  const { exitCode, value } = await run(recorded);
  assert.deepEqual(recorded.keptAtTurn, [[shown.id.toString()]], 'the read is kept before the turn waits on the board');
  assert.deepEqual([exitCode, value, recorded.turns], [0, { read: [shown.id.toString()], queued: [], refused: [], kept: [] }, [['run/critic', 'turn-started', recordingOf('codex', 'UserPromptSubmit').event.session_id, EVENT_MADE, READING_PROCESS]]]);
  const cases = {
    'a session the event does not give': [harnessEvent('codex', 'UserPromptSubmit', { prompt, session_id: undefined }), {}, /session_id/],
    'a board that fails to record it': [harnessEvent('codex', 'UserPromptSubmit', { prompt }), { turnFailure: new TypeError('disk on fire') }, /disk on fire/],
  };
  for (const [name, [stdin, options, why]] of Object.entries(cases)) {
    const reaches = await readDoorReaching(stdin, options);
    const outcome = await run(reaches);
    assert.deepEqual([outcome.exitCode, outcome.value.read, reaches.reads], [0, [shown.id.toString()], [[shown.id.toString(), 'run/critic']]], name);
    assert.match(outcome.value.turnFailed ?? '', why, name);
    assert.equal(JSON.parse(outcome.stdout).systemMessage, `agent-board: the start of your turn was not recorded, as ${outcome.value.turnFailed}; the turn's next event that the board records starts it`, name);
  }
});

test("board-read refused by the board, as a member it does not let in, tells its Codex user in one sentence with the refusal's words, exit 0, and keeps the read", async () => {
  const shown = messageSaying('shown');
  const refusal = new BoardRefusal('not-granted', 'the credential is not run/critic\'s');
  const reaches = await readDoorReaching(harnessEvent('codex', 'UserPromptSubmit', { prompt: framed(shown, { reader: critic }) }), { refusals: { [shown.id.toString()]: refusal } });
  const outcome = await runSingleCommand('board-read', READ, ['--as', 'run/critic', '--harness', 'codex'], reaches.io);
  assert.deepEqual([outcome.exitCode, JSON.parse(outcome.stdout)], [0, { systemMessage: "agent-board: the board refused a read of yours, not-granted: the credential is not run/critic's; put that right, and the read, kept on this machine, is asked for again by itself" }]);
  assert.deepEqual(await reaches.kept.held(), [shown.id.toString()]);
});

test('board-read whose board never answers a read tells its Codex user why, the read kept', async () => {
  const shown = messageSaying('shown');
  const reaches = await readDoorReaching(harnessEvent('codex', 'UserPromptSubmit', { prompt: framed(shown, { reader: critic }) }));
  const port = await reaches.io.port();
  port.markRead = () => new Promise(() => {});
  const outcome = await runSingleCommand('board-read', READ, ['--as', 'run/critic', '--harness', 'codex', '--timeout', '300'], reaches.io);
  assert.deepEqual([outcome.exitCode, outcome.gaveUp, JSON.parse(outcome.stdout)], [0, true, { systemMessage: `agent-board: a read of yours is not written yet, as ${GIVEN_UP}; it is kept on this machine and asked for again by itself` }]);
  assert.deepEqual(await reaches.kept.held(), [shown.id.toString()]);
});

test('board-read whose board never answers a read tells its pi user why on standard error, the read kept', async () => {
  const shown = messageSaying('shown');
  const reaches = await readDoorReaching(JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: framed(shown, { reader: critic }) }] }] }));
  const port = await reaches.io.port();
  port.markRead = () => new Promise(() => {});
  const outcome = await runSingleCommand('board-read', READ, ['--as', 'run/critic', '--harness', 'pi', '--timeout', '300'], reaches.io);
  assert.deepEqual([outcome.exitCode, outcome.gaveUp, outcome.value.kept, outcome.stderr], [0, true, [shown.id.toString()], `board-read: a read of yours is not written yet, as ${GIVEN_UP}; it is kept on this machine and asked for again by itself\n`]);
});
