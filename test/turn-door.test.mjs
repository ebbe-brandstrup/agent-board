import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { endOfTurn, ownerAmong, postRequestOf, refusedForGood, settledInOrder, TURN_END_WAIT_MS } from '../src/turn-door.mjs';

const ended = { id: 't1', prompts: [], reply: 'done', ended: 'whole' };
const goingOn = { id: 't2', prompts: [], reply: undefined, ended: undefined };
const seen = (more = {}) => ({ current: 't2', harnessGone: false, waited: 0, ...more });

test("a turn's end is waited for until the harness records it, whatever earlier turns ended", () => {
  assert.deepEqual(endOfTurn([ended, goingOn], seen()), { wait: true });
  assert.deepEqual(endOfTurn([], seen()), { wait: true });
  const turns = [ended, { ...goingOn, ended: 'cut' }];
  assert.deepEqual(endOfTurn(turns, seen()), { file: turns });
});

test('a turn still going on when its harness has gone is filed as cut off, the others as they ended', () => {
  assert.deepEqual(endOfTurn([ended, goingOn], seen({ harnessGone: true })), { file: [ended, { ...goingOn, ended: 'cut' }] });
});

test("an end not recorded within the bound is left to the session's next event", () => {
  assert.deepEqual(endOfTurn([goingOn], seen({ waited: TURN_END_WAIT_MS - 1 })), { wait: true });
  assert.deepEqual(endOfTurn([goingOn], seen({ waited: TURN_END_WAIT_MS })), { leave: true });
});

test("a refusal is for good with the board's reason, but for one the board may take back once it is reached or has room", () => {
  assert.equal(refusedForGood(new BoardRefusal('too-large', 'over the limit')), 'too-large: over the limit');
  for (const code of ['no-board', 'board-failed', 'outbox-full', 'unconfirmed']) assert.equal(refusedForGood(new BoardRefusal(code, 'later')), undefined, code);
  assert.equal(refusedForGood(new Error('a fault')), undefined);
});

test('the owner is the one member whose messages may be recorded, and nobody where none or more than one may', () => {
  const [owner, second, peer] = ['owner', 'second', 'run/a'].map(MemberId.parse);
  const recorded = (id) => ({ id, recorded: true });
  assert.equal(ownerAmong([{ id: peer }, recorded(owner)]), owner);
  assert.equal(ownerAmong([{ id: peer }]), undefined);
  assert.equal(ownerAmong([recorded(owner), recorded(second)]), undefined);
});

test('posts are made in their order up to the first the board may take later, one it will never take being settled with its reason', async () => {
  const posts = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const refusals = { b: new BoardRefusal('too-large', 'over the limit'), c: new BoardRefusal('no-board', 'not reached') };
  const asked = [];
  const settled = await settledInOrder(posts, async ({ id }) => {
    asked.push(id);
    if (refusals[id] !== undefined) throw refusals[id];
  });
  assert.deepEqual([settled, asked], [[{ id: 'a' }, { id: 'b', refused: 'too-large: over the limit' }], ['a', 'b', 'c']]);
});

test("the owner's message is asked for as recorded by the member it was typed to, and names no thread where it starts its own; the reply is the member's own", () => {
  const [member, owner] = ['run/critic', 'owner'].map(MemberId.parse);
  const [A, B] = ['A', 'B'].map((letter) => letter.padStart(26, '0'));
  const plain = (request) => JSON.parse(JSON.stringify(request));
  assert.deepEqual(plain(postRequestOf({ id: A, from: 'owner', thread: A, text: 'an ask', filedBy: 'default' }, { member, owner })), { from: 'owner', to: 'run/critic', recordedBy: 'run/critic', id: A, text: 'an ask', filedBy: 'default' });
  assert.deepEqual(plain(postRequestOf({ id: B, from: 'agent', thread: A, replyTo: A, text: 'done', filedBy: 'agent', fields: { about: 'x' } }, { member, owner })), { from: 'run/critic', to: 'owner', id: B, thread: A, replyTo: A, text: 'done', filedBy: 'agent', fields: { about: 'x' } });
});
