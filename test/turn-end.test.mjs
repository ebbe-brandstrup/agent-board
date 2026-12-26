import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { framed, RENEWAL_NOTE } from '../src/receiver/frame.mjs';
import { idsNeeded, messagesToRead, threadsToRead, turnsToFile, withEndedTurn } from '../src/turn-end.mjs';
import { EMPTY_TURN_RECORD, withPrompt, withSaid } from '../src/turn-record.mjs';

const id = (letters) => letters.padStart(26, '0');
const [M1, M2, M3, H1, H2, X1, A, B, C] = ['M1', 'M2', 'M3', 'H1', 'H2', 'X1', 'A', 'B', 'C'].map(id);
const [owner, agent, other] = ['owner', 'run/critic', 'run/builder'].map(MemberId.parse);
const IDS = Array.from({ length: 12 }, (_, index) => id(`N${String.fromCharCode(65 + index)}`));
const [N1, N2] = IDS;
const typed = (text) => ({ text, typed: true });
const given = (text) => ({ text, typed: false });
const turn = (of, prompts, more = {}) => ({ id: of, prompts, reply: 'done', ended: 'whole', ...more });
const frame = (of, thread, from, text = 'bump node') => framed({ id: BoardId.parse(of), thread: BoardId.parse(thread), from, text, verifiedBy: 'os-user' }, { reader: agent });
const prompted = (...prompts) => prompts.reduce((record, [of, name, text]) => withPrompt(record, { id: of, turn: name, text }), EMPTY_TURN_RECORD);
const end = (record, ended, known = {}) => withEndedTurn(record, ended, { owner, ids: IDS, messages: {}, latest: {}, ...known });
const made = ({ posts }) => posts.map(({ id: of, from, thread, text }) => [of, from, thread, text]);
const names = (turns) => turns.map((each) => each.id);

test('the turns to file are those that ended after the last one filed, though no event told of their end', () => {
  const turns = [turn('t1', [typed('a')]), turn('t2', [typed('b')], { ended: 'cut', reply: undefined }), turn('t3', [typed('c')]), turn('t4', [typed('d')], { ended: undefined })];
  assert.deepEqual(names(turnsToFile(end(EMPTY_TURN_RECORD, turns[0]), turns, { current: 't4' })), ['t2', 't3']);
});

test('where no turn of the session was filed, they start at the first the record was told of or, told of none, at the one of the event, so no turn from before the member kept a record is filed', () => {
  const turns = ['t1', 't2', 't3', 't4'].map((of) => turn(of, [typed(of)]));
  assert.deepEqual(names(turnsToFile(prompted([M1, 't2', 't2']), turns, { current: 't4' })), ['t2', 't3', 't4']);
  assert.deepEqual(names(turnsToFile(EMPTY_TURN_RECORD, turns, { current: 't4' })), ['t4']);
  assert.deepEqual(names(turnsToFile(EMPTY_TURN_RECORD, turns, { current: 't5' })), []);
});

test('where no turn of the session was filed, one this machine saw begin while the board was out of reach is filed too, and one filed since is not filed again', () => {
  const turns = ['t1', 't2', 't3', 't4'].map((of) => turn(of, [typed(of)]));
  assert.deepEqual(names(turnsToFile(EMPTY_TURN_RECORD, turns, { current: 't4', begun: ['another session', 't2'] })), ['t2', 't3', 't4']);
  assert.deepEqual(names(turnsToFile(end(EMPTY_TURN_RECORD, turns[2]), turns, { current: 't4', begun: ['t2'] })), ['t4']);
});

test("a message of the owner's the board did not send this member, as one pasted from another session, is not answered in its thread", () => {
  const ended = end(EMPTY_TURN_RECORD, turn('t1', [typed(`${frame(H1, A, owner)}\n\nwhat does this mean?`)]));
  assert.deepEqual(ended.posts.map(({ from, thread }) => [from, thread]), [['owner', N1], ['agent', N1]]);
});

test('a typed prompt takes the id it was given as it came, and one no event told of takes a new one', () => {
  const ended = end(prompted([M1, 't1', 'one\r\n']), turn('t1', [typed('one'), typed('two')]));
  assert.deepEqual(made(ended).slice(0, 2), [[M1, 'owner', M1, 'one'], [N2, 'owner', M1, 'two']]);
  assert.deepEqual(ended.prompts, []);
});

test('of prompts alike, a turn takes the one that came in it, and otherwise the oldest', () => {
  const record = prompted([M1, 't1', 'go on'], [M2, 't2', 'go on'], [M3, 't2', 'go on']);
  assert.equal(made(end(record, turn('t2', [typed('go on')])))[0][0], M2);
  assert.equal(made(end(record, turn('t9', [typed('go on')])))[0][0], M1);
  assert.deepEqual(made(end(record, turn('t2', [typed('go on'), typed('go on')]))).slice(0, 2).map(([of]) => of), [M2, M3]);
});

test('a prompt no person typed posts nothing as the owner, and goes from the record', () => {
  const ended = end(prompted([M1, 't1', 'a background task ended']), turn('t1', [given('a background task ended')]));
  assert.deepEqual([ended.posts, ended.prompts], [[], []]);
});

test("the owner's message handed over is answered in its thread, unless the board holds the member's own reply to it, and another member's makes the reply an aside", () => {
  const wake = given(`<task>${frame(H1, A, owner)}\n\n${frame(H2, B, owner)}\n\n${frame(X1, C, other)}</task>`);
  const messages = { [H1]: { text: 'bump node', answered: false }, [H2]: { text: 'why slow?', answered: true } };
  const ended = end(EMPTY_TURN_RECORD, turn('t1', [wake]), { messages });
  assert.deepEqual(ended.posts.map(({ thread, replyTo }) => [thread, replyTo]), [[A, H1]]);
  assert.deepEqual(ended.asks, [{ thread: B, line: 'why slow?' }, { thread: A, line: 'bump node' }]);
  const aside = end(ended, turn('t2', [given(frame(X1, C, other))]));
  assert.deepEqual(aside.posts.at(-1).filedBy, 'aside');
});

test('of a typed prompt that holds a frame of the board, only the words beside it are the owner\'s, and with none it is not a message', () => {
  const both = end(EMPTY_TURN_RECORD, turn('t1', [typed(`${frame(X1, C, other)}\n\nand hurry`)]));
  assert.deepEqual(made(both)[0], [N1, 'owner', N1, 'and hurry']);
  assert.deepEqual(made(end(EMPTY_TURN_RECORD, turn('t1', [typed(frame(X1, C, other))]))), []);
});

test("the reply to an ask the agent named answers the owner's latest message there", () => {
  const record = withSaid(end(EMPTY_TURN_RECORD, turn('t0', [typed('hello')])), { ask: A });
  assert.deepEqual(end(record, turn('t1', [given('a task ended')]), { latest: { [A]: H2 } }).posts.at(-1).replyTo, H2);
});

test('a turn cut off files what the owner typed and no reply, and one begun by a renewal wake alone files nothing', () => {
  assert.deepEqual(made(end(prompted([M1, 't1', 'one']), turn('t1', [typed('one')], { ended: 'cut', reply: 'half' }))), [[M1, 'owner', M1, 'one']]);
  const known = end(EMPTY_TURN_RECORD, turn('t0', [typed('hello')]));
  const renewed = end(known, turn('t1', [given(`<task>${RENEWAL_NOTE}</task>`)]));
  assert.deepEqual([renewed.posts, renewed.filed], [known.posts, ['t0', 't1']]);
});

test("a turn needs the owner's messages handed over in it from the board, and the threads the agent named there", () => {
  const record = withSaid(withSaid(withSaid(prompted([M1, 't1', 'one']), { ask: B }), { ask: 'new' }), { ask: C, message: M1 });
  assert.deepEqual(threadsToRead(record), [B, C]);
  const known = end(prompted([M2, 't0', 'an ask']), turn('t0', [typed('an ask')]));
  assert.deepEqual(threadsToRead(withSaid(known, { ask: M2 })), [M2]);
  assert.deepEqual(messagesToRead(turn('t1', [given(frame(H1, A, owner)), given(frame(X1, C, other))]), owner).map(String), [H1]);
});

test('the ids said to be enough for a turn are, where it holds typed prompts, messages of two threads and named asks', () => {
  const record = withSaid(withSaid(EMPTY_TURN_RECORD, { ask: B }), { ask: C });
  const ended = turn('t1', [typed('one'), typed('two'), given(frame(H1, A, owner))]);
  const ids = IDS.slice(0, idsNeeded(record, ended));
  assert.equal(new Set(end(record, ended, { ids }).posts.map((each) => each.id)).size, 4);
  assert.equal(N2, ids[1]);
  const apart = withSaid(prompted([M1, 't2', 'one'], [M2, 't2', 'two']), { ask: 'new', message: M2 });
  const inThree = turn('t2', [typed('one'), typed('two'), given(frame(H1, A, owner))]);
  const replies = end(apart, inThree, { ids: IDS.slice(0, idsNeeded(apart, inThree)), messages: { [H1]: { text: 'an ask', answered: false } } }).posts.filter(({ from }) => from === 'agent');
  assert.deepEqual([replies.length, replies.every((each) => each.id !== undefined)], [3, true]);
});
