import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { readWhatWasShown } from '../src/receiver/read-door.mjs';
import { STEP_WAIT_MS, byDeadline, stepDeadline } from '../src/receiver/step-wait.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { virtualClock } from './support/values/clock.mjs';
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
  assert.deepEqual(await byDeadline(Promise.resolve(8), Infinity, clock), { value: 8 });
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
