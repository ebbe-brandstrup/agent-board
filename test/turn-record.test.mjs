import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { NEW_ASK, NO_ASK } from '../src/filing.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { MAX_TEXT_BYTES } from '../src/text-limit.mjs';
import { EMPTY_TURN_RECORD, isAThreadOfTheBoard, MAX_ASKS, MAX_KEPT, MAX_KEPT_BYTES, parseTurnRecord, replyIdsNeeded, serialiseTurnRecord, startOf, withDeclared, withoutPosted, withPrompt, withSaid, withTurnFiled } from '../src/turn-record.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const id = (letters) => letters.padStart(26, '0');
const [M1, M2, M3, H1, A, B, R1, R2, R3, D1, D2] = ['M1', 'M2', 'M3', 'H1', 'A', 'B', 'R1', 'R2', 'R3', 'D1', 'D2'].map(id);
const prompt = (of, text) => ({ id: of, text });
const handed = { id: H1, thread: A, line: 'bump node' };
const given = (...asked) => withPrompt(EMPTY_TURN_RECORD, { asked });
const reply = { text: 'done', ids: [R1, R2, R3] };
const end = (record, more = {}) => withTurnFiled(record, { turn: 't1', asked: record.asked.map((message) => message.id), notTyped: [], answered: [], latest: {}, reply, ...more });
const made = ({ posts }) => posts.map(({ id: post, thread }) => [post, thread]);

test('a prompt is kept once, and at most the latest of what the session was given', () => {
  const record = given(prompt(M1, 'one'), handed);
  assert.deepEqual(withPrompt(record, { asked: [prompt(M1, 'one'), prompt(M2, 'two')] }).asked, [prompt(M1, 'one'), handed, prompt(M2, 'two')]);
  const many = Array.from({ length: MAX_KEPT + 1 }, (_, index) => prompt(id(`P${index}`), 'x'));
  assert.deepEqual(given(...many).asked, many.slice(1));
});

test('a prompt longer than a message may be is refused as too-large, and prompts and declared texts are each kept while they fit together, the latest first', () => {
  assert.throws(() => given(prompt(M1, 'x'.repeat(MAX_TEXT_BYTES + 1))), refusedAs('too-large'));
  const half = 'é'.repeat(MAX_KEPT_BYTES / 4);
  const three = [M1, M2, M3].map((of) => prompt(of, half));
  assert.deepEqual(given(...three).asked, three.slice(1));
  assert.deepEqual(three.reduce(withDeclared, EMPTY_TURN_RECORD).declared, three.slice(1));
});

test("another member's message handed over in the turn is remembered until the turn is filed", () => {
  const record = withPrompt(withPrompt(EMPTY_TURN_RECORD, { othersHandedOver: true }), { asked: [prompt(M1, 'one')] });
  assert.equal(record.othersHandedOver, true);
  assert.equal(end(record).othersHandedOver, false);
});

test('what the agent says adds an ask for its reply, each once, and puts a typed message in the ask it named last', () => {
  const said = [{ ask: A }, { ask: NEW_ASK }, { ask: A }, { ask: B, message: M1 }, { ask: NEW_ASK, message: M1 }].reduce(withSaid, given(prompt(M1, 'one')));
  assert.deepEqual(said.said, { reply: [A, NEW_ASK], messages: { [M1]: NEW_ASK } });
});

test('board ask refuses a message the turn does not hold, one a reader sent, and `none` said of a message', () => {
  const record = given(prompt(M1, 'one'), handed);
  for (const said of [{ ask: A, message: M2 }, { ask: A, message: H1 }, { ask: NO_ASK, message: M1 }]) assert.throws(() => withSaid(record, said), refusedAs('bad-invocation'), JSON.stringify(said));
});

test('an ask is a thread the board has to hold unless it is new, none, a typed message of the turn or an ask the record keeps', () => {
  const record = given(prompt(M1, 'one'), handed);
  assert.deepEqual([NEW_ASK, NO_ASK, M1, A, H1].map((ask) => isAThreadOfTheBoard(record, ask)), [false, false, false, true, true]);
  assert.equal(isAThreadOfTheBoard(end(record), M1), false, 'the thread of a post still to make');
});

test('a declaration is spent by one prompt, and one no prompt matched stays for a later turn with its reference', () => {
  const [first, again] = [{ id: D1, text: 'the brief', ref: { source: 'mail', id: '7' } }, { id: D2, text: 'the brief', ref: { source: 'mail', id: '8' } }];
  const ended = end([first, again].reduce(withDeclared, given(prompt(M1, 'the brief'))));
  assert.deepEqual(ended.declared, [again]);
  assert.deepEqual(ended.posts, []);
});

test('a declared text is at most as long as a message, its reference is two short lines, and at most the latest are kept', () => {
  assert.throws(() => withDeclared(EMPTY_TURN_RECORD, { id: D1, text: 'x'.repeat(MAX_TEXT_BYTES + 1) }), refusedAs('too-large'));
  assert.throws(() => withDeclared(EMPTY_TURN_RECORD, { id: D1, text: 'x', ref: { source: 'a\nb', id: '1' } }), refusedAs('bad-field'));
  const many = Array.from({ length: MAX_KEPT + 1 }, (_, index) => ({ id: id(`P${index}`), text: `${index}` }));
  assert.deepEqual(many.reduce(withDeclared, EMPTY_TURN_RECORD).declared, many.slice(1));
});

test("a turn's end puts its posts in the record with their ids, and takes out what the turn used and what was said of it", () => {
  const ended = end(withSaid(given(prompt(M1, 'one'), handed), { ask: NEW_ASK, message: M1 }));
  assert.deepEqual(made(ended), [[M1, M1], [R1, M1], [R2, A]]);
  assert.deepEqual([ended.asked, ended.said], [[], { reply: [], messages: {} }]);
});

test("ids minted for a reply survive a second run of the turn's end, which changes nothing, though the next turn has begun", () => {
  const next = withSaid(withPrompt(end(given(prompt(M1, 'one'))), { asked: [prompt(M2, 'two')] }), { ask: M1 });
  assert.equal(end(next, { asked: [M1, M2], reply: { text: 'done', ids: [R3] } }), next);
  assert.deepEqual(made(next), [[M1, M1], [R1, M1]]);
});

test('a prompt the turn does not name stays for a later turn, and one no person typed is dropped', () => {
  const ended = end(given(prompt(M1, 'one'), prompt(M2, 'two'), prompt(M3, 'a wake')), { asked: [M1], notTyped: [M3] });
  assert.deepEqual(ended.asked, [prompt(M2, 'two')]);
  assert.deepEqual(made(ended), [[M1, M1], [R1, M1]]);
});

test('a message handed over that the board holds an answer to is not answered again', () => {
  assert.deepEqual(made(end(given(handed), { answered: [H1] })), []);
  assert.deepEqual(made(end(given(handed))), [[R1, A]]);
});

test('a turn with no message of the owner posts its reply only once the owner has ever written to the member', () => {
  assert.deepEqual(made(end(EMPTY_TURN_RECORD)), []);
  const known = withoutPosted(end(given(handed)), [R1]);
  assert.deepEqual(made(end(known, { turn: 't2', reply: { text: 'more', ids: [R2] } })), [[R2, R2]]);
});

test('the posts of a turn the board did not take are made before those of the next, and each goes once the board has it', () => {
  const first = withoutPosted(end(given(prompt(M1, 'one'))), [M1]);
  const second = end(withPrompt(first, { asked: [prompt(M2, 'two')] }), { turn: 't2', reply: { text: 'also', ids: [R2, R3] } });
  assert.deepEqual(made(second), [[R1, M1], [M2, M2], [R2, M2]]);
});

test('the asks kept are the latest the owner wrote in, the latest first, each under the start of what the owner first wrote', () => {
  const ended = end(given(prompt(M1, '\n  why is it slow?\nmore'), handed));
  assert.deepEqual(ended.asks, [{ thread: M1, line: 'why is it slow?' }, { thread: A, line: 'bump node' }]);
  const again = end(withPrompt(ended, { asked: [{ ...handed, id: H1.replace('H', 'J'), line: 'and lint' }] }), { turn: 't2' });
  assert.deepEqual(again.asks, [{ thread: A, line: 'bump node' }, { thread: M1, line: 'why is it slow?' }]);
  const many = Array.from({ length: MAX_ASKS + 1 }, (_, index) => ({ id: id(`K${index}`), thread: id(`T${index}`), line: 'x' }));
  assert.deepEqual(end(given(...many), { answered: many.map((message) => message.id) }).asks.map(({ thread }) => thread), many.slice(1).reverse().map(({ thread }) => thread));
});

test('the start of a text is one line of it, never empty and never longer than a line may be', () => {
  assert.deepEqual([startOf('\r\n\tfirst \u2028second'), startOf(' \n'), startOf('x'.repeat(300)).length], ['first', '(blank)', 256]);
});

test('a reply has enough ids for every ask it may go to', () => {
  const record = withSaid(given(prompt(M1, 'one'), handed), { ask: B });
  assert.equal(replyIdsNeeded(record), 4);
});

test('a record reads back equal from its text, and text that is none is refused as bad-record', () => {
  const full = withDeclared(withSaid(withPrompt(end(given(prompt(M1, 'one'), handed)), { asked: [prompt(M2, 'two'), { ...handed, id: M3 }], othersHandedOver: true }), { ask: A, message: M2 }), { id: D1, text: 'x', ref: { source: 'mail', id: '7' } });
  assert.deepEqual(parseTurnRecord(serialiseTurnRecord(full)), full);
  const broken = [{ asked: [{ id: 'x', text: 'y' }] }, { asked: [null] }, { said: { reply: ['x'], messages: {} } }, { said: { reply: [], messages: { x: A } } }, { declared: [{ id: D1 }] }, { posts: [{ ...full.posts[0], from: 'run/critic' }] }, { asks: [{ thread: A, line: '' }] }, { filed: [7] }, { extra: 1 }];
  for (const change of broken) assert.throws(() => parseTurnRecord(JSON.stringify({ ...full, ...change })), refusedAs('bad-record'), JSON.stringify(change));
  assert.throws(() => parseTurnRecord('{'), refusedAs('bad-record'));
});
