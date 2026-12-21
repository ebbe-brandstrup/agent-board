import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isDecided } from '../src/forwarder/decisions.mjs';
import { ASKS, requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { entriesAfter, lookUpOf, publishedMessage, refusalIn } from '../src/local/view-answers.mjs';
import { NO_HEAD } from '../src/local/views.mjs';
import { BoardRefusal, isOfOneMessage } from '../src/refusal.mjs';
import { factsRead, unreadableMessage } from '../src/unreadable.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const ID = BoardId.parse('01KCB6Y0P0000000000000000A');
const AT = '2026-12-13T10:00:00.000Z';
const post = newPost({ id: ID, from: builder, to: critic, text: 'hello', verifiedBy: 'grants-alone', at: AT, threadOf: () => undefined });
const fact = (kind) => newFact({ fact: kind, about: ID, by: kind === 'read' ? critic : builder, at: AT });
/** A message's files as published: its post at commit 2 and its delivered fact at 2, and its read at commit 4. */
const FILES = { post: { commit: 2, address: { from: builder, to: critic }, record: () => post }, facts: [{ kind: 'delivered', commit: 2, record: () => fact('delivered') }, { kind: 'read', commit: 4, record: () => fact('read') }] };
const shown = (files, commit) => {
  const { address, post: held, facts } = publishedMessage(files, { commit });
  return { address, post: held(), facts: factsRead(facts()) };
};

test('a message shows only the files the publication mark covers: none before its post is covered, then each fact once its commit is', () => {
  const address = { from: builder, to: critic };
  const none = { address: undefined, post: undefined, facts: {} };
  assert.deepEqual(shown(FILES, 1), none);
  assert.deepEqual(shown(FILES, 3), { address, post, facts: { delivered: AT } });
  assert.deepEqual(shown(FILES, 4), { address, post, facts: { delivered: AT, read: AT } });
  assert.deepEqual(shown({ post: undefined, facts: [] }, 9), none);
});

test('a message whose records cannot be read is decided on as any other, by whom it is between and which facts it has, and refuses only whoever asks for what they hold', () => {
  const refused = () => { throw unreadableMessage(ID); };
  const files = { post: { ...FILES.post, record: refused }, facts: FILES.facts.map((file) => ({ ...file, record: refused })) };
  const lookUp = lookUpOf({ member: critic, head: NO_HEAD, messages: new Map([[ID.toString(), publishedMessage(files, { commit: 4 })]]), refusals: new Map() });
  assert.deepEqual([lookUp.addressed(ID), Object.keys(lookUp.facts(ID)), isDecided(lookUp, { owner: critic, name: requestFileName({ message: ID, fact: ASKS.read, attempt: ID }) })], [{ from: builder, to: critic, acknowledged: true }, ['delivered', 'read'], true]);
  for (const ask of [() => lookUp.post(ID), () => lookUp.facts(ID).read]) assert.throws(ask, (error) => error.code === 'bad-record' && isOfOneMessage(error));
});

test("a member's post request is decided once the mark covers its delivered fact, and not before", () => {
  const name = requestFileName({ message: ID });
  const asOf = (commit) => lookUpOf({ member: builder, head: NO_HEAD, messages: new Map([[ID.toString(), publishedMessage(FILES, { commit })]]), refusals: new Map() });
  assert.deepEqual([isDecided(asOf(1), { owner: builder, name }), isDecided(asOf(2), { owner: builder, name })], [false, true]);
});

test("a message to the member is acknowledged once its head no longer lists it unacknowledged, and another member's message is not the member's to acknowledge", () => {
  const messages = new Map([[ID.toString(), publishedMessage(FILES, { commit: 4 })]]);
  const name = requestFileName({ message: ID, fact: ASKS.acknowledge, attempt: ID });
  const waiting = lookUpOf({ member: critic, head: { ...NO_HEAD, unacknowledged: [ID.toString()] }, messages, refusals: new Map() });
  const done = lookUpOf({ member: critic, head: NO_HEAD, messages, refusals: new Map() });
  assert.deepEqual([waiting.addressed(ID).acknowledged, done.addressed(ID).acknowledged], [false, true]);
  assert.deepEqual([isDecided(waiting, { owner: critic, name }), isDecided(done, { owner: critic, name })], [false, true]);
  assert.equal(lookUpOf({ member: builder, head: NO_HEAD, messages, refusals: new Map() }).addressed(ID).acknowledged, false);
});

test('a refusal read from its view says whether it is of the one message, as the view does', () => {
  for (const ofOneMessage of [true, false]) assert.equal(isOfOneMessage(refusalIn({ commit: 3, code: 'not-granted', why: 'because', ofOneMessage }, { commit: 3 })), ofOneMessage);
});

test("a refusal counts once the mark covers the commit that recorded it, and is the member's own request's alone", () => {
  const view = { commit: 3, code: 'not-granted', why: 'because', ofOneMessage: true };
  const counted = (mark) => refusalIn(view, { commit: mark });
  assert.deepEqual([counted(2), counted(3)?.code, counted(3)?.message, refusalIn(undefined, { commit: 9 })], [undefined, 'not-granted', 'because', undefined]);
  const lookUp = lookUpOf({ member: builder, head: NO_HEAD, messages: new Map(), refusals: new Map([['the-request', new BoardRefusal('not-granted', 'because')]]) });
  assert.deepEqual([lookUp.refusal(builder, 'the-request')?.code, lookUp.refusal(critic, 'the-request')], ['not-granted', undefined]);
});

test("a source's pointers are read after a place, from the commits the mark covers, at most a limit of them, in record order", () => {
  const pages = [{ entries: [{ seq: 1, commit: 1 }, { seq: 3, commit: 2 }] }, { entries: [{ seq: 5, commit: 2 }, { seq: 8, commit: 4 }, { seq: 9, commit: 5 }] }];
  assert.deepEqual(entriesAfter(pages, { after: 1, mark: { commit: 4 }, limit: 10 }).map(({ seq }) => seq), [3, 5, 8]);
  assert.deepEqual(entriesAfter(pages, { after: 0, mark: { commit: 5 }, limit: 2 }).map(({ seq }) => seq), [1, 3]);
});
