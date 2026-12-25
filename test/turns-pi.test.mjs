import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MAX_KEPT } from '../src/turn-record.mjs';
import { piTurns } from '../src/turns/pi.mjs';

const typed = (text) => ({ text, typed: true });
const input = (text, source = 'interactive') => ['input', { text, source }];
const begins = ['before_agent_start', {}];
const enters = (text) => ['message_start', { message: { role: 'user', content: [{ type: 'text', text }] } }];
const says = (text, stopReason = 'stop') => ['message_end', { message: { role: 'assistant', content: [{ type: 'text', text }], stopReason } }];
const settles = (aborted = false) => ['agent_settled', { aborted }];

function follow(events, { hasUI = true } = {}) {
  let named = 0;
  const turns = piTurns(() => { named += 1; return `t${named}`; });
  for (const [name, event] of events) turns.take(name, event, { hasUI });
  return turns;
}
const shape = (events) => follow(events).turns().map(({ id, prompts, reply, ended }) => [id, prompts, reply, ended]);

test('A41 a pi turn holds what entered the conversation in it, a wake its extension sent being no person\'s, and its last reply once pi has settled', () => {
  const events = [input('one'), begins, enters('one'), says('draft', 'toolUse'), input('a wake', 'extension'), input('two'), enters('two'), enters('a wake'), says('done')];
  assert.deepEqual(shape(events), [['t1', [typed('one'), typed('two'), { text: 'a wake', typed: false }], 'done', undefined]]);
  assert.equal(shape([...events, settles()])[0][3], 'whole');
});

test("a prompt given to pi's print mode, which has no window, is no person's", () => {
  assert.deepEqual(follow([input('one'), begins, enters('one'), says('done'), settles()], { hasUI: false }).turns()[0].prompts, [{ text: 'one', typed: false }]);
});

test('A41 a prompt Escape puts back into the editor belongs to the turn it enters, and the turn it cut off has ended without a reply', () => {
  const cutOff = [input('one'), begins, enters('one'), input('two'), says('', 'aborted'), settles(true)];
  assert.deepEqual(shape([...cutOff, input('two and more'), begins, enters('two and more'), says('done'), settles()]), [['t1', [typed('one')], '', 'cut'], ['t2', [typed('two and more')], 'done', 'whole']]);
});

test("A41 a turn that ends on an error of the model is cut off, and one pi tried again after an error is not", () => {
  assert.equal(shape([begins, enters('one'), says('', 'error'), settles()])[0][3], 'cut');
  assert.equal(shape([begins, enters('one'), says('', 'error'), says('done'), settles()])[0][3], 'whole');
});

test('the latest turns are given, no more than a turn record keeps the names of, and the one that goes on is named', () => {
  const turns = follow(Array.from({ length: MAX_KEPT + 1 }, () => [begins, settles()]).flat());
  assert.deepEqual([turns.turns().length, turns.turns()[0].id, turns.current()], [MAX_KEPT, 't2', `t${MAX_KEPT + 1}`]);
});
