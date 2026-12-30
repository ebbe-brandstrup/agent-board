import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, newRecurringFact } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { entriesOf, filteredPageWalk, grantsSnapshotHash, listingAsked, pageOf, parseLabel, parseThread, readerGrantsDigest, serialiseThread, threadLabel, threadRevision, totalOf } from '../src/thread-listing.mjs';
import { answeredWalk } from '../src/walk.mjs';

const [owner, agent, other] = ['owner', 'run/agent', 'run/other'].map((id) => MemberId.parse(id));
const id = (letter) => BoardId.parse(`01JDQ0000000000000000000${letter}0`);
const [A, B, C, D] = ['A', 'B', 'C', 'D'].map(id);
const LONGEST_LINE = 'é/.*'.repeat(64);

const thread = (given = {}) => ({
  id: A, first: A, last: B, lastFrom: agent, unread: 0, finished: false, filings: { agent: 1, default: 0, unfiled: 0, aside: 0 }, kind: 'conversation', participants: [owner, agent], ...given,
});
const label = (which, place, given = {}) => parseLabel(threadLabel({ id: which, place, thread: thread({ id: which, ...given }) }));
const chosen = (labels, asked) => pageOf(labels, listingAsked(asked)).given.map(({ id: each }) => each);
const names = (...ids) => ids.map(String);

test('a thread reads back from the text a board keeps of it as it was, one stamped with nothing and one emptied among them', () => {
  for (const each of [thread(), thread({ project: 'agent-board', effort: LONGEST_LINE, firstLine: 'hello world', unread: 3, finished: true, kind: 'aside' })]) {
    assert.deepEqual(parseThread(serialiseThread(A, each)), each);
  }
  assert.equal(parseThread(serialiseThread(A, undefined)), undefined);
});

test('text that is no thread the board keeps is refused bad-record', () => {
  const whole = JSON.parse(serialiseThread(A, thread()));
  for (const damaged of ['', '[]', '{}', ...[{ unread: -1 }, { kind: 'other' }, { participants: ['..'] }, { filings: { agent: 1 } }, { last: 'x' }].map((change) => JSON.stringify({ ...whole, ...change }))]) {
    assert.throws(() => parseThread(damaged), (error) => error instanceof BoardRefusal && error.code === 'bad-record', damaged);
  }
});

test("a thread's label is one line of tokens a file name and a NATS subject both take, whatever its project and effort hold", () => {
  const text = threadLabel({ id: A, place: Number.MAX_SAFE_INTEGER, thread: thread({ project: LONGEST_LINE, effort: LONGEST_LINE, kind: 'conversation', unread: 1, finished: true }) });
  assert.match(text, /^[A-Za-z0-9=]+(\.[A-Za-z0-9=]+){6}$/);
  assert.ok(text.length < 200, text);
});

test('text that is no label is none, as a file a person left in the folder is', () => {
  const whole = threadLabel({ id: A, place: 1, thread: thread() });
  for (const text of ['', '.DS_Store', `${whole}.more`, whole.replace('open', 'ajar'), whole.replace('.1.', '.01.'), whole.slice(0, -1)]) assert.equal(parseLabel(text), undefined, text);
});

test('limits combine: a thread is listed where it matches every one given, by its project and effort as they are written', () => {
  const at = { project: 'agent-board', effort: 'threads' };
  const labels = [label(A, 1, at), label(B, 2, { ...at, finished: true }), label(C, 3, { ...at, effort: 'Threads' }), label(D, 4, { ...at, kind: 'unfiled' })];
  const given = [{}, { open: true }, { project: 'agent-board' }, { effort: 'threads' }, { kinds: ['unfiled'] }, { project: 'other' }, { ...at, open: true, kinds: ['conversation'] }];
  assert.deepEqual(given.map((asked) => chosen(labels, asked)), [names(D, C, B, A), names(D, C, A), names(D, C, B, A), names(D, B, A), names(D), [], names(A)]);
});

test('a listing with no kind given lists no aside, and its total counts none', () => {
  const labels = [label(A, 1, { unread: 1 }), label(B, 2, { kind: 'aside', unread: 1 }), label(C, 3, { kind: 'unfiled' })];
  assert.deepEqual(chosen(labels, {}), names(C, A));
  assert.deepEqual(totalOf(labels, listingAsked({ open: true })), { threads: 2, unread: 1 });
  assert.deepEqual(totalOf(labels, listingAsked({ open: true, kinds: ['aside'] })), { threads: 1, unread: 1 });
});

test('a thread emptied by moves is in no listing and no total, whatever is asked for', () => {
  const labels = [parseLabel(threadLabel({ id: A, place: 0, thread: undefined }))];
  assert.equal(labels[0].id, A.toString());
  assert.deepEqual([chosen(labels, {}), totalOf(labels, listingAsked({ open: true }))], [[], { threads: 0, unread: 0 }]);
});

test('pages follow one another, the latest activity first, and repeat and miss none, the last of them saying that nothing follows', () => {
  const labels = [label(B, 20), label(D, 41), label(A, 7), label(C, 30)];
  const pages = [];
  let after;
  do {
    const { given, next } = pageOf(labels, listingAsked({ limit: 2, after }));
    pages.push(given.map((each) => each.id));
    after = next;
  } while (after !== undefined);
  assert.deepEqual(pages, [names(D, C), names(B, A)]);
});

test('a total is given on the first page of a listing limited to open threads and on no other', () => {
  assert.deepEqual([{ open: true }, { open: true, limit: 0 }, { open: true, after: '3' }, {}, { open: false }].map((asked) => listingAsked(asked).counted), [true, true, false, false, false]);
});

test('a listing of none gives no thread and nothing to go on from', () => {
  assert.deepEqual(pageOf([label(A, 1)], listingAsked({ limit: 0 })), { given: [], next: undefined });
});

test('a place to go on from that no listing gave is refused bad-position', () => {
  for (const after of ['', 'x', '-1', '1.5', '01', '99999999999999999999']) assert.throws(() => listingAsked({ after }), (error) => error instanceof BoardRefusal && error.code === 'bad-position', after);
});

const AT = '2026-12-19T10:00:00.000Z';
const posted = (place, which, { from = agent, to = owner, thread: into = A } = {}) => ({ place, address: { from, to }, record: newPost({ id: which, from, to, text: 'x', verifiedBy: 'credential', thread: into, at: AT, threadOf: () => undefined }) });
const said = (place, fact, about, by = owner) => ({ place, record: newFact({ fact, about, by, at: AT }) });
const filed = (place, about, into) => ({ place, record: newRecurringFact({ id: D, number: 1, fact: 'filed', about, by: agent, at: AT, thread: into }) });
/** What `entriesOf` gives of thread A, by member: the place of its last post, how many posts the member has not read, and whether it is emptied. */
const entered = (held) => Object.fromEntries(entriesOf(A, held).map(({ member, label: text, text: entry }) => [`${member}`, [parseLabel(text).place, parseThread(entry)?.unread, parseLabel(text).state]]));

test('a thread is entered for each member that has a post in it, as that member has it, whatever order its records are given in', () => {
  const held = [said(9, 'read', A), posted(3, A), posted(12, C, { to: other }), posted(7, B)];
  assert.deepEqual(entered(held), { owner: [7, 1, 'open'], 'run/agent': [12, 0, 'open'], 'run/other': [12, 1, 'open'] });
});

test('a member whose every post was moved out of a thread is given an entry that says so, so an earlier one never stands', () => {
  assert.deepEqual(entered([posted(1, A), posted(2, B, { to: other }), filed(3, B, C)]), { owner: [1, 1, 'open'], 'run/agent': [1, 0, 'open'], 'run/other': [0, undefined, 'emptied'] });
});

test('a post that cannot be read is left out of its thread and hides nothing else of it', () => {
  assert.deepEqual(entered([posted(1, A), { place: 2, address: { from: agent, to: owner }, record: undefined }, { place: 3, address: { from: agent }, record: undefined }]), { owner: [1, 1, 'open'], 'run/agent': [1, 0, 'open'] });
});

test('A70, A71: entriesOf with grants publishes entries for granted observers, empties revoked existingReaders, and preserves participant entries under conflicts', () => {
  const grants = grantsFrom({
    members: {
      owner: { read: ['run/agent'] },
      'run/agent': { address: ['run/other'] },
      'run/other': { address: ['run/agent'] },
    },
  });
  const held = [posted(1, A, { from: agent, to: other }), posted(2, B, { from: other, to: agent })];
  const ghost = MemberId.parse('run/ghost');
  const entries = Object.fromEntries(entriesOf(A, held, grants, { existingReaders: [ghost] }).map(({ member, label: text, text: entry }) => [member.toString(), { label: parseLabel(text), thread: parseThread(entry) }]));
  assert.equal(entries.owner.label.place, 1, 'one-sided read grant sees only agent -> other');
  assert.equal(entries.owner.thread.last.toString(), A.toString());
  assert.equal(entries.owner.thread.unread, 0);
  assert.equal(entries.owner.thread.finished, false);
  assert.equal(entries['run/agent'].label.place, 2);
  assert.equal(entries['run/other'].label.place, 2);
  assert.equal(entries['run/ghost'].label.state, 'emptied');
  assert.equal(entries['run/ghost'].thread, undefined);
});

test('A70: filteredPageWalk scans in batches, skips undefined and StandIn entries, stops at limit+1 when uncounted, and handles limit 0', async () => {
  const labels = [label(D, 40), label(C, 30), label(B, 20), label(A, 10)];
  const byId = new Map([
    [D.toString(), undefined],
    [C.toString(), thread({ id: C, participants: [agent, other] })],
    [B.toString(), { id: B, unreadable: 'damaged' }],
    [A.toString(), thread({ id: A, participants: [agent, other] })],
  ]);
  const batches = [];
  const run = (asked) => answeredWalk(filteredPageWalk(labels, listingAsked(asked), 2), {
    entries: ({ ids }) => { batches.push(ids); return ids.map((each) => byId.get(each)); },
  }, 'filtered');
  assert.deepEqual(await run({ of: other, limit: 0 }), { given: [], next: undefined, matchedLabels: [] });
  assert.deepEqual(batches, [], 'uncounted limit 0 performs no scan');
  const page1 = await run({ of: other, limit: 1 });
  assert.deepEqual([page1.given.map((each) => each.id.toString()), page1.next], [[C.toString()], '30']);
  const countedZero = await run({ open: true, of: other, limit: 0 });
  assert.deepEqual([countedZero.given, countedZero.next, countedZero.matchedLabels.map((each) => each.id)], [[], undefined, [C.toString(), A.toString()]]);
});

test('A75: threadRevision, readerGrantsDigest, and grantsSnapshotHash are deterministic and change when grants or retirements change', () => {
  assert.equal(threadRevision({ a: 1 }), threadRevision({ a: 1 }));
  assert.notEqual(threadRevision({ a: 1 }), threadRevision({ a: 2 }));
  const base = grantsFrom({ members: { owner: { address: ['run/agent'], read: ['run/agent'] }, 'run/agent': { project: 'p' }, 'run/other': {} } });
  const retired = grantsFrom({ members: { owner: { address: ['run/agent'], read: ['run/agent'] }, 'run/agent': { project: 'p', retiredTo: 'run/other' }, 'run/other': {} } });
  assert.notEqual(readerGrantsDigest(base, owner), readerGrantsDigest(retired, owner));
  assert.notEqual(grantsSnapshotHash(base), grantsSnapshotHash(retired));
});
