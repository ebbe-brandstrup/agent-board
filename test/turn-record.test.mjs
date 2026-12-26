import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { NEW_ASK, NO_ASK } from '../src/filing.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { MAX_TEXT_BYTES } from '../src/text-limit.mjs';
import { EMPTY_TURN_RECORD, isAThreadOfTheBoard, MAX_ASKS, MAX_KEPT, MAX_KEPT_BYTES, parseTurnRecord, serialiseTurnRecord, startOf, textKey, withAllTold, withDeclared, withPostAnswered, withPrompt, withSaid, withTurnFiled } from '../src/turn-record.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const id = (letters) => letters.padStart(26, '0');
const [M1, M2, M3, H1, A, B, R1, R2, R3, D1, D2] = ['M1', 'M2', 'M3', 'H1', 'A', 'B', 'R1', 'R2', 'R3', 'D1', 'D2'].map(id);
const prompt = (of, text) => ({ id: of, text });
const handed = { id: H1, thread: A, line: 'bump node', answered: false };
const given = (...prompts) => prompts.reduce((record, each) => withPrompt(record, { ...each, turn: 't1' }), EMPTY_TURN_RECORD);
const promptIds = ({ prompts }) => prompts.map((each) => each.id);
const reply = { text: 'done', ids: [R1, R2, R3] };
const end = (record, more = {}) => withTurnFiled(record, { turn: 't1', taken: promptIds(record), asked: [], othersHandedOver: false, latest: {}, reply, ...more });
const taken = (record, ...posts) => posts.reduce((held, post) => withPostAnswered(held, post, { taken: true }), record);
const made = ({ posts }) => posts.map(({ id: post, thread }) => [post, thread]);

test('a prompt is kept with its turn, at most the latest of them, and by what matches its text, which the record does not hold', () => {
  const record = given(prompt(M1, 'one'), prompt(M2, 'two'));
  assert.deepEqual(record.prompts.map(({ id: of, turn }) => [of, turn]), [[M1, 't1'], [M2, 't1']]);
  assert.equal(record.prompts[0].text, textKey('one'));
  assert.equal(serialiseTurnRecord(given(prompt(M1, 'a private word'))).includes('private'), false);
  const many = Array.from({ length: MAX_KEPT + 1 }, (_, index) => prompt(id(`P${index}`), 'x'));
  assert.deepEqual(promptIds(given(...many)), many.slice(1).map((each) => each.id));
});

test('a text matches itself whatever its line ends and the white space around it, and no other text', () => {
  assert.equal(textKey(' one\r\ntwo\n'), textKey('one\ntwo'));
  assert.notEqual(textKey('one'), textKey('two'));
});

test('declared texts are kept while they fit together, the latest first', () => {
  const half = 'é'.repeat(MAX_KEPT_BYTES / 4);
  const three = [D1, D2, M3].map((of) => ({ id: of, text: half }));
  assert.deepEqual(three.reduce(withDeclared, EMPTY_TURN_RECORD).declared, three.slice(1));
});

test('what the agent says adds an ask for its reply, each once, and puts a typed message in the ask it named last', () => {
  const said = [{ ask: A }, { ask: NEW_ASK }, { ask: A }, { ask: B, message: M1 }, { ask: NEW_ASK, message: M1 }].reduce(withSaid, given(prompt(M1, 'one')));
  assert.deepEqual(said.said, { reply: [A, NEW_ASK], messages: { [M1]: NEW_ASK } });
});

test('board ask refuses a message the turn does not hold, and `none` said of a message', () => {
  const record = given(prompt(M1, 'one'));
  for (const said of [{ ask: A, message: M2 }, { ask: NO_ASK, message: M1 }]) assert.throws(() => withSaid(record, said), refusedAs('bad-invocation'), JSON.stringify(said));
});

test('an ask is a thread the board has to hold unless it is new, none, a typed message of the turn or an ask the record keeps', () => {
  const record = given(prompt(M1, 'one'));
  assert.deepEqual([NEW_ASK, NO_ASK, M1, A].map((ask) => isAThreadOfTheBoard(record, ask)), [false, false, false, true]);
  assert.equal(isAThreadOfTheBoard(end(record, { asked: [prompt(M1, 'one')] }), M1), false, 'the thread of a post still to make');
});

test('a declaration is spent by one prompt, and one no prompt matched stays for a later turn with its reference', () => {
  const [first, again] = [{ id: D1, text: 'the brief', ref: { source: 'mail', id: '7' } }, { id: D2, text: 'the brief', ref: { source: 'mail', id: '8' } }];
  const ended = end([first, again].reduce(withDeclared, given(prompt(M1, 'the brief'))), { asked: [prompt(M1, 'the brief')] });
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
  const ended = end(withSaid(given(prompt(M1, 'one')), { ask: NEW_ASK, message: M1 }), { asked: [prompt(M1, 'one'), handed] });
  assert.deepEqual(made(ended), [[M1, M1], [R1, M1], [R2, A]]);
  assert.deepEqual([ended.prompts, ended.said], [[], { reply: [], messages: {} }]);
});

test("ids minted for a reply survive a second run of the turn's end, which changes nothing, though the next turn has begun", () => {
  const next = withSaid(withPrompt(end(given(prompt(M1, 'one')), { asked: [prompt(M1, 'one')] }), { ...prompt(M2, 'two'), turn: 't2' }), { ask: M1 });
  assert.equal(end(next, { asked: [prompt(M2, 'two')], reply: { text: 'done', ids: [R3] } }), next);
  assert.deepEqual(made(next), [[M1, M1], [R1, M1]]);
});

test('a prompt the turn did not take stays for a later turn, and one it took that no person typed is gone', () => {
  const ended = end(given(prompt(M1, 'one'), prompt(M2, 'two'), prompt(M3, 'a wake')), { taken: [M1, M3], asked: [prompt(M1, 'one')] });
  assert.deepEqual(promptIds(ended), [M2]);
  assert.deepEqual(made(ended), [[M1, M1], [R1, M1]]);
});

test("a message handed over that the board holds the member's own reply to is not answered again", () => {
  assert.deepEqual(made(end(EMPTY_TURN_RECORD, { asked: [{ ...handed, answered: true }] })), []);
  assert.deepEqual(made(end(EMPTY_TURN_RECORD, { asked: [handed] })), [[R1, A]]);
});

test('a turn with no message of the owner posts its reply only once the owner has ever written to the member', () => {
  assert.deepEqual(made(end(EMPTY_TURN_RECORD)), []);
  const known = taken(end(EMPTY_TURN_RECORD, { asked: [handed] }), R1);
  assert.deepEqual(made(end(known, { turn: 't2', reply: { text: 'more', ids: [R2] } })), [[R2, R2]]);
});

test('the posts of a turn the board did not take are made before those of the next, and each goes once the board has it', () => {
  const first = taken(end(EMPTY_TURN_RECORD, { asked: [prompt(M1, 'one')] }), M1);
  const second = end(first, { turn: 't2', asked: [prompt(M2, 'two')], reply: { text: 'also', ids: [R2, R3] } });
  assert.deepEqual(made(second), [[R1, M1], [M2, M2], [R2, M2]]);
});

test('a post the board will never take leaves the record, and its user is told which it was and why, once', () => {
  const ended = end(EMPTY_TURN_RECORD, { asked: [prompt(M1, 'one\ntwo')] });
  const refused = withPostAnswered(taken(ended, M1), R1, { refused: 'it is too long' });
  assert.deepEqual([refused.posts, refused.untold], [[], ['the board refused the agent\'s reply "done", so no reader has it: it is too long']]);
  assert.match(withPostAnswered(ended, M1, { refused: 'x' }, [R2]).untold[0], /your message "one"/);
  assert.deepEqual(end(refused, { turn: 't2' }).untold, refused.untold, 'kept until told');
  assert.deepEqual(withAllTold(refused).untold, []);
  assert.equal(withAllTold(ended), ended);
});

test('where the board refuses the post a thread was to begin with, the next post into it begins it under a new id, answering nothing refused, and the ask is known by it', () => {
  const ended = withSaid(end(EMPTY_TURN_RECORD, { asked: [prompt(M1, 'one'), handed] }), { ask: M1 });
  assert.deepEqual(made(ended), [[M1, M1], [R1, M1], [R2, A]]);
  const refused = withPostAnswered(ended, M1, { refused: 'too long' }, [M2, M3]);
  assert.deepEqual(refused.posts.map(({ id: of, thread, replyTo }) => [of, thread, replyTo]), [[M2, M2, undefined], [R2, A, H1]]);
  assert.deepEqual([refused.asks.map(({ thread }) => thread), refused.said.reply], [[M2, A], [M2]]);
});

test('an ask whose only post the board refused is none any more, and what the agent said of it is of a new one', () => {
  const ended = withSaid(end(EMPTY_TURN_RECORD, { asked: [prompt(M1, 'one')], reply: undefined }), { ask: M1 });
  const refused = withPostAnswered(ended, M1, { refused: 'too long' });
  assert.deepEqual([refused.posts, refused.asks, refused.said.reply], [[], [], [NEW_ASK]]);
});

test('a post the board failed in deciding is held under a new id with all that names it, its user told only where asked to, and an answer about a post not held changes nothing', () => {
  const ended = end(EMPTY_TURN_RECORD, { asked: [prompt(M1, 'one')] });
  const failed = withPostAnswered(ended, M1, { failed: 'a fault' }, [M2, R2]);
  assert.deepEqual(failed.posts.map(({ id: of, thread, replyTo, text }) => [of, thread, replyTo, text]), [[M2, M2, undefined, 'one'], [R2, M2, M2, 'done']]);
  assert.deepEqual([failed.asks[0].thread, failed.untold], [M2, []]);
  assert.match(withPostAnswered(ended, M1, { failed: 'a fault', tell: true }, [M2, R2]).untold[0], /failed to take your message "one".*: a fault$/);
  assert.equal(withPostAnswered(failed, M1, { failed: 'a fault' }, [M3, R3]), failed);
});

test('the asks kept are the latest the owner wrote in, the latest first, each under the start of what the owner first wrote', () => {
  const ended = end(EMPTY_TURN_RECORD, { asked: [prompt(M1, '\n  why is it slow?\nmore'), handed] });
  assert.deepEqual(ended.asks, [{ thread: M1, line: 'why is it slow?' }, { thread: A, line: 'bump node' }]);
  const again = end(ended, { turn: 't2', asked: [{ ...handed, id: H1.replace('H', 'J'), line: 'and lint' }] });
  assert.deepEqual(again.asks, [{ thread: A, line: 'bump node' }, { thread: M1, line: 'why is it slow?' }]);
  const many = Array.from({ length: MAX_ASKS + 1 }, (_, index) => ({ id: id(`K${index}`), thread: id(`T${index}`), line: 'x', answered: true }));
  assert.deepEqual(end(EMPTY_TURN_RECORD, { asked: many }).asks.map(({ thread }) => thread), many.slice(1).reverse().map(({ thread }) => thread));
});

test('the start of a text is one line of it, never empty and never longer than a line may be', () => {
  assert.deepEqual([startOf('\r\n\tfirst \u2028second'), startOf(' \n'), startOf('x'.repeat(300)).length], ['first', '(blank)', 256]);
});

test('a record reads back equal from its text, and text that is none is refused as bad-record', () => {
  const full = withDeclared(withSaid(withPrompt(end(EMPTY_TURN_RECORD, { asked: [prompt(M1, 'one'), handed] }), { ...prompt(M2, 'two'), turn: 't2' }), { ask: A, message: M2 }), { id: D1, text: 'x', ref: { source: 'mail', id: '7' } });
  assert.deepEqual(parseTurnRecord(serialiseTurnRecord(full)), full);
  const broken = [{ prompts: [{ id: 'x', turn: 't', text: 'y' }] }, { prompts: [null] }, { said: { reply: ['x'], messages: {} } }, { said: { reply: [], messages: { x: A } } }, { declared: [{ id: D1 }] }, { posts: [{ ...full.posts[0], from: 'run/critic' }] }, { asks: [{ thread: A, line: '' }] }, { filed: [7] }, { untold: [7] }, { extra: 1 }];
  for (const change of broken) assert.throws(() => parseTurnRecord(JSON.stringify({ ...full, ...change })), refusedAs('bad-record'), JSON.stringify(change));
  assert.throws(() => parseTurnRecord('{'), refusedAs('bad-record'));
});
