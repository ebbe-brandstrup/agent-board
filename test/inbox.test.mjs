import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { INBOX_GROUP, inboxGroups, inboxItem, inboxShown } from '../src/inbox.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, newRecurringFact } from '../src/records.mjs';
import { heldFacts, heldLog, unreadableMessage } from '../src/unreadable.mjs';

const [lead, agent] = ['run/lead', 'run/agent'].map((text) => MemberId.parse(text));
const [A, B, C, D, E] = ['A', 'B', 'C', 'D', 'E'].map((letter) => BoardId.parse(`01JDQ0000000000000000000${letter}0`));
const AT = '2026-12-19T10:00:00.000Z';
const plain = (value) => JSON.parse(JSON.stringify(value));

const cannotBeRead = (id) => () => { throw unreadableMessage(id); };
const factOf = (id, fact, given = {}) => [fact, () => newFact({ fact, about: id, by: agent, at: AT, ...given })];
const [read, returned, undeliverable] = [(id) => factOf(id, 'read'), (id) => factOf(id, 'returned', { successor: lead }), (id) => factOf(id, 'undeliverable', { state: 'offline' })];
const filed = (id, thread) => ['1', () => newRecurringFact({ id: E, number: 1, fact: 'filed', about: id, by: lead, at: AT, thread })];
/** A message to the agent as a board gives it: what reads its post, its facts and its log. */
const message = (id, { held = [], post } = {}) => ({
  id,
  post: post ?? (() => newPost({ id, from: lead, to: agent, text: `text of ${id}`, verifiedBy: 'credential', at: AT, threadOf: () => undefined })),
  facts: () => heldFacts(held),
  log: () => heldLog(held),
});
const standsFor = (id) => ({ id: id.toString(), unreadable: unreadableMessage(id).message });

test('A57 an item is its post with its facts', () => {
  assert.deepEqual(plain(inboxItem(message(A, { held: [read(A), filed(A, B)] }))), {
    kind: 'post', id: A.toString(), from: 'run/lead', to: 'run/agent', text: `text of ${A}`, verifiedBy: 'credential', thread: A.toString(), at: AT,
    facts: { read: AT, filed: { thread: B.toString(), by: 'run/lead', at: AT } },
  });
});

test('A57 a message whose post or a fact of whose cannot be read is its id and why', () => {
  const damaged = [message(A, { post: cannotBeRead(A) }), message(B, { held: [['delivered', cannotBeRead(B)]] }), message(C, { held: [['1', cannotBeRead(C)]] })];
  assert.deepEqual(damaged.map((one) => plain(inboxItem(one))), [A, B, C].map(standsFor));
});

test('A57 the unread of an inbox are its messages neither read nor returned, in the order they are given, told from which facts are held and not from what they say', () => {
  const messages = [
    message(A, { held: [undeliverable(A)] }),
    message(B, { held: [read(B)] }),
    message(C, { held: [undeliverable(C), returned(C)] }),
    message(D, { held: [['read', cannotBeRead(D)]] }),
    message(E, { post: cannotBeRead(E) }),
  ];
  const idsShown = (options) => inboxShown(messages, options).map(({ id }) => id.toString());
  assert.deepEqual([idsShown({ unread: true }), idsShown({ unread: false })], [[A, E].map(String), [A, B, C, D, E].map(String)]);
});

test('A57 a message whose post the board does not hold is left out, whole and unread alone', () => {
  for (const unread of [true, false]) assert.deepEqual(inboxShown([undefined, message(A)], { unread }).map(({ id }) => id.toString()), [A.toString()]);
});

test('A65 messages are read in groups of bounded size and number, in order, and one over the bound alone', () => {
  const { bytes, messages } = INBOX_GROUP;
  assert.deepEqual([bytes, messages], [8 * 1024 * 1024, 500]);
  const listed = (...sizes) => sizes.map((size, address) => ({ address, bytes: size }));
  const grouped = (...sizes) => inboxGroups(listed(...sizes)).map((group) => group.map(({ address }) => address));
  assert.deepEqual(grouped(), []);
  assert.deepEqual(grouped(bytes - 1, 1, 1), [[0, 1], [2]]);
  assert.deepEqual(grouped(1, bytes + 1, 1, 1), [[0], [1], [2, 3]]);
  assert.deepEqual(inboxGroups(listed(...Array(2 * messages + 1).fill(1))).map(({ length }) => length), [messages, messages, 1]);
});
