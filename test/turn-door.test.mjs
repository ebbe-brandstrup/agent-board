import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { BoardRefusal, ofOneMessage, recordedRefusal } from '../src/refusal.mjs';
import { answerAboutPost, endOfTurn, filingTurns, makePosts, ownerAmong, postRequestOf, refusedForGood, TURN_END_WAIT_MS } from '../src/turn-door.mjs';
import { EMPTY_TURN_RECORD, withSaid } from '../src/turn-record.mjs';
import { virtualClock } from './support/values/clock.mjs';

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

test("a refusal met in opening or reading the board is for good with its reason, but for one that may be answered otherwise once the board is reached or has room", () => {
  assert.equal(refusedForGood(new BoardRefusal('too-large', 'over the limit')), 'too-large: over the limit');
  for (const code of ['no-board', 'board-failed', 'outbox-full', 'unconfirmed']) assert.equal(refusedForGood(new BoardRefusal(code, 'later')), undefined, code);
  assert.equal(refusedForGood(new Error('a fault')), undefined);
});

test('the owner is the one member whose messages may be recorded, and nobody where none or more than one may', () => {
  const [typing, second, peer] = ['owner', 'second', 'run/a'].map(MemberId.parse);
  const recordable = (each) => ({ id: each, recorded: true });
  assert.equal(ownerAmong([{ id: peer }, recordable(typing)]), typing);
  assert.equal(ownerAmong([{ id: peer }]), undefined);
  assert.equal(ownerAmong([recordable(typing), recordable(second)]), undefined);
});

/** The refusal a board recorded for a request, as a poster reads it back. */
const recorded = (code) => recordedRefusal({ code, why: 'why', ofOneMessage: false });
const throwing = (error) => async () => { throw error; };

test("a post is settled only by the board's own answer about it, which a refusal's code alone does not say", async () => {
  assert.deepEqual(await answerAboutPost(async () => ({ id: 'x', thread: 'x' })), { taken: true });
  assert.deepEqual(await answerAboutPost(async () => ({ id: 'x', queued: 'no-forwarder' })), { waits: true });
  assert.deepEqual(await answerAboutPost(async () => ({ id: 'x', pending: true, means: 'still waiting' })), { waits: true });
  assert.deepEqual(await answerAboutPost(throwing(recorded('not-granted'))), { refused: 'not-granted: why' });
  assert.deepEqual(await answerAboutPost(throwing(recorded('board-failed'))), { failed: 'why' });
  assert.deepEqual(await answerAboutPost(throwing(ofOneMessage(new BoardRefusal('id-reused', 'why')))), { refused: 'id-reused: why' });
  assert.deepEqual(await answerAboutPost(throwing(new BoardRefusal('too-large', 'why'))), { refused: 'too-large: why' });
  for (const error of ['board-failed', 'not-granted', 'no-credential', 'no-board', 'unconfirmed'].map((code) => new BoardRefusal(code, 'why')).concat(new Error('a fault'))) assert.deepEqual(await answerAboutPost(throwing(error)), { later: true }, error.code);
});

const [member, owner, other] = ['run/critic', 'owner', 'run/builder'].map(MemberId.parse);
const id = (letters) => letters.padStart(26, '0');
const [A, B, C, D] = ['A', 'B', 'C', 'D'].map(id);
const filed = (of, thread, text, more = {}) => ({ id: of, from: 'agent', thread, text, filedBy: 'default', ...more });

/** A member's port that holds `record` and answers a post of `text` as `answers[text]` does, or takes it; and the texts asked for, each with its id and thread. */
function boardAnswering(record, answers = {}) {
  const asked = [];
  const port = {
    post: async ({ id: of, thread, text }) => {
      asked.push([text, of.toString(), (thread ?? of).toString()]);
      return answers[text]?.(asked.filter(([each]) => each === text).length) ?? { id: of.toString(), thread: (thread ?? of).toString() };
    },
    changeTurn: async (_member, change) => { record = await change(record); return record; },
  };
  return { port, asked, held: () => record, texts: () => asked.map(([text]) => text) };
}
const refusing = (error) => () => { throw error; };
const making = (board) => makePosts({ port: board.port, member, owner, record: board.held(), clock: virtualClock() });
const holding = (...posts) => ({ ...EMPTY_TURN_RECORD, posts });

test('posts are made in their order, each going from the record once the board has it, and one that waits for a forwarder staying, up to the first the board could not be asked about', async () => {
  const board = boardAnswering(holding(...['a', 'b', 'c', 'd'].map((text, index) => filed([A, B, C, D][index], A, text))), { b: () => ({ queued: 'no-forwarder' }), c: refusing(new BoardRefusal('no-board', 'not reached')) });
  assert.equal(await making(board), false);
  assert.deepEqual([board.texts(), board.held().posts.map(({ text }) => text)], [['a', 'b', 'c'], ['b', 'c', 'd']]);
});

test('a post the board failed in deciding is asked for at once under another id, with those that name it', async () => {
  const board = boardAnswering(holding(filed(A, A, 'the ask', { from: 'owner' }), filed(B, A, 'done', { replyTo: A })), { 'the ask': (times) => { if (times === 1) throw recorded('board-failed'); } });
  assert.equal(await making(board), true);
  const [[, first], [, second, thread], [, , repliesIn]] = board.asked;
  assert.deepEqual([first, second !== A, thread, repliesIn], [A, true, second, second]);
  assert.deepEqual([board.held().posts, board.held().untold], [[], []]);
});

test('a post the board fails in deciding under its new id too stays, with those after it, and its user is told', async () => {
  const board = boardAnswering(holding(filed(A, A, 'the ask'), filed(B, A, 'done')), { 'the ask': refusing(recorded('board-failed')) });
  assert.equal(await making(board), false);
  assert.deepEqual([board.texts(), board.held().posts.map(({ text }) => text), board.held().untold.length], [['the ask', 'the ask'], ['the ask', 'done'], 1]);
});

test("filing reads from the board the owner's messages sent to this member alone, and the owner's latest message in a thread the agent named", async () => {
  const wake = [[A, member], [B, other]].map(([of, reader]) => framed({ id: BoardId.parse(of), thread: BoardId.parse(of), from: owner, text: 'x', verifiedBy: 'os-user' }, { reader })).join('\n\n');
  const shown = { [A]: { from: owner, to: member, text: 'an ask' }, [B]: { from: owner, to: other, text: "another's" } };
  const port = { show: async (_member, of) => shown[of], posts: async () => [], thread: async () => [{ id: BoardId.parse(D), from: owner, to: member }, { id: BoardId.parse(A), from: member, to: owner }] };
  const filing = (turn) => filingTurns({ port, member, owner, turns: [turn], current: 't1', begun: [], clock: virtualClock() });
  const answered = await filing({ id: 't1', prompts: [{ text: wake, typed: false }], reply: 'done', ended: 'whole' })(EMPTY_TURN_RECORD);
  assert.deepEqual(answered.posts.map(({ thread, replyTo }) => [thread, replyTo]), [[A, A]]);
  const named = await filing({ id: 't1', prompts: [{ text: 'a task ended', typed: false }], reply: 'done', ended: 'whole' })(withSaid(EMPTY_TURN_RECORD, { ask: C }));
  assert.deepEqual(named.posts.map(({ thread, replyTo }) => [thread, replyTo]), [[C, D]]);
});

test("A78: latestFrom ignores an owner's message addressed to another member in a cross-agent thread", async () => {
  const port = { show: async () => undefined, posts: async () => [], thread: async () => [{ id: BoardId.parse(D), from: owner, to: other }, { id: BoardId.parse(A), from: member, to: owner }] };
  const named = await filingTurns({ port, member, owner, turns: [{ id: 't1', prompts: [{ text: 'a task ended', typed: false }], reply: 'done', ended: 'whole' }], current: 't1', begun: [], clock: virtualClock() })(withSaid(EMPTY_TURN_RECORD, { ask: C }));
  assert.deepEqual(named.posts.map(({ thread, replyTo }) => [thread, replyTo]), [[C, undefined]]);
});

/** The turn that took up the owner's ask `A`, filed on a board that holds the member's own posts `own`, each with the message it was posted after, and what it asks of them. */
async function filedAfter(own) {
  const wake = framed({ id: BoardId.parse(A), thread: BoardId.parse(A), from: owner, text: 'why is it slow?', verifiedBy: 'os-user' }, { reader: member });
  const port = {
    show: async () => ({ from: owner, to: member, text: 'why is it slow?' }),
    facts: async () => ({ answered: '2026-12-01T10:00:00.000Z' }),
    posts: async (reader, from, { after }) => {
      assert.deepEqual([reader, from, String(after)], [member, member, A]);
      return own;
    },
  };
  const { posts } = await filingTurns({ port, member, owner, turns: [{ id: 't1', prompts: [{ text: wake, typed: false }], reply: 'it was the cache', ended: 'whole' }], current: 't1', begun: [], clock: virtualClock() })(EMPTY_TURN_RECORD);
  return posts.map(({ text, thread, replyTo }) => [text, thread, replyTo]);
}

test("a turn's reply is posted to the owner's message though the board holds it answered, where the member itself replied to another message or to none", async () => {
  for (const own of [[], [{ id: BoardId.parse(C), from: member, replyTo: BoardId.parse(D) }, { id: BoardId.parse(D), from: member }, { id: BoardId.parse(B), unreadable: 'damaged' }]]) assert.deepEqual(await filedAfter(own), [['it was the cache', A, A]]);
});

test("a turn's reply is not posted to a message the member itself replied to, whatever thread its own reply is in", async () => {
  assert.deepEqual(await filedAfter([{ id: BoardId.parse(C), from: member, thread: BoardId.parse(D), replyTo: BoardId.parse(A) }]), []);
});

test("the owner's message is asked for as recorded by the member it was typed to, and names no thread where it starts its own; the reply is the member's own", () => {
  const plain = (request) => JSON.parse(JSON.stringify(request));
  assert.deepEqual(plain(postRequestOf({ id: A, from: 'owner', thread: A, text: 'an ask', filedBy: 'default' }, { member, owner })), { from: 'owner', to: 'run/critic', recordedBy: 'run/critic', id: A, text: 'an ask', filedBy: 'default' });
  assert.deepEqual(plain(postRequestOf({ id: B, from: 'agent', thread: A, replyTo: A, text: 'done', filedBy: 'agent', fields: { about: 'x' } }, { member, owner })), { from: 'run/critic', to: 'owner', id: B, thread: A, replyTo: A, text: 'done', filedBy: 'agent', fields: { about: 'x' } });
});
