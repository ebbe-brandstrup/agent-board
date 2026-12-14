import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import {
  headAt, headsBefore, isLaterThan, linkName, NO_MARK, PAGE_SIZE, pagesAppended, pagesFrom, parseHead, parseMark, parsePage, parsePointer, parseRefusal,
  publicationOf, recordInLine,
} from '../src/local/views.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const ID = BoardId.parse('01KCB6Y0P0000000000000000A');
const OTHER = '01KCB6Y0P0000000000000000B';
const AT = '2026-12-13T10:00:00.000Z';
/** A post whose text takes more bytes than characters, so a place in the commit file counted in characters would be wrong. */
const post = newPost({ id: ID, from: builder, to: critic, text: 'héllo ✓', verifiedBy: 'grants-alone', at: AT, threadOf: () => undefined });
const delivered = newFact({ fact: 'delivered', about: ID, by: builder, at: AT });
const NO_PAGES = new Map();

/** What a record's `publication` reads for commit 3, which recorded one post and its delivered fact. */
const commitOfOnePost = ({ heads = [], refusals = [] } = {}) => ({
  commit: 3,
  posts: [{ seq: 7, id: ID.toString(), kind: 'post', sender: builder, recipient: critic, text: serialiseRecord(post) }],
  facts: [{ seq: 9, id: ID.toString(), kind: 'delivered', sender: builder, recipient: critic, text: serialiseRecord(delivered) }],
  refusals,
  heads,
});

/** The record a pointer names, read from the commit file's bytes as a member reads it. */
const recordAt = (commitText, { at, length }, named) => recordInLine(Buffer.from(commitText).subarray(at, at + length).toString('utf8'), named);

test("a publication writes the commit's posts and facts as one commit file named by the commit, a line each with its place and its record as the record holds it", () => {
  const { commit } = publicationOf(commitOfOnePost(), NO_PAGES);
  assert.equal(commit.number, 3);
  const lines = commit.text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
  assert.deepEqual(lines, [{ seq: 7, record: JSON.parse(serialiseRecord(post)) }, { seq: 9, record: JSON.parse(serialiseRecord(delivered)) }]);
});

test("each record is linked by its message's id and its kind to where it sits in the commit file, in bytes", () => {
  const { commit, links } = publicationOf(commitOfOnePost(), NO_PAGES);
  assert.deepEqual(links.map(({ name }) => name), [linkName(ID, 'post'), linkName(ID, 'delivered')]);
  const [postAt, factAt] = links.map(({ target }) => parsePointer(target));
  assert.deepEqual([postAt.commit, recordAt(commit.text, postAt, { id: ID.toString(), kind: 'post' }).record.text], [3, 'héllo ✓']);
  assert.deepEqual([factAt.commit, recordAt(commit.text, factAt, { id: ID.toString(), kind: 'delivered' }).seq], [3, 9]);
});

test('a line that holds another record than the one its link or page names is refused bad-record', () => {
  const { commit, links } = publicationOf(commitOfOnePost(), NO_PAGES);
  const factAt = parsePointer(links[1].target);
  for (const named of [{ id: ID.toString(), kind: 'post' }, { id: OTHER, kind: 'delivered' }]) {
    assert.throws(() => recordAt(commit.text, factAt, named), (error) => error.code === 'bad-record', JSON.stringify(named));
  }
});

test("a post is pointed to from its sender's and its recipient's posts, and a fact from its message's sender's and recipient's facts, each pointer saying where the record sits and from which commit", () => {
  const { commit, pages } = publicationOf(commitOfOnePost(), NO_PAGES);
  const pointed = pages.map(({ source, first, text }) => [source.records, source.of, source.member.toString(), first, parsePage(text).entries.map(({ seq, id, kind, commit: from }) => ({ seq, id, kind, from }))]);
  assert.deepEqual(pointed, [
    ['posts', 'sender', 'run/builder', 7, [{ seq: 7, id: ID.toString(), kind: 'post', from: 3 }]],
    ['posts', 'recipient', 'run/critic', 7, [{ seq: 7, id: ID.toString(), kind: 'post', from: 3 }]],
    ['facts', 'sender', 'run/builder', 9, [{ seq: 9, id: ID.toString(), kind: 'delivered', from: 3 }]],
    ['facts', 'recipient', 'run/critic', 9, [{ seq: 9, id: ID.toString(), kind: 'delivered', from: 3 }]],
  ]);
  const factEntry = parsePage(pages[2].text).entries[0];
  assert.equal(recordAt(commit.text, factEntry, factEntry).record.fact, 'delivered');
});

test('a source fills its last page to the page size, then starts the next, named by the place of its first pointer', () => {
  const held = Array.from({ length: PAGE_SIZE - 1 }, (_, index) => ({ seq: index + 1, id: `m${index}` }));
  const pages = pagesAppended({ first: 1, entries: held }, [{ seq: PAGE_SIZE, id: 'last of the first' }, { seq: PAGE_SIZE + 4, id: 'first of the next' }]);
  assert.deepEqual(pages.map(({ first, entries }) => [first, entries.length, entries.at(-1).id]), [[1, PAGE_SIZE, 'last of the first'], [PAGE_SIZE + 4, 1, 'first of the next']]);
});

test('a source whose last page is full writes only the new page', () => {
  const full = Array.from({ length: PAGE_SIZE }, (_, index) => ({ seq: index + 1, id: `m${index}` }));
  assert.deepEqual(pagesAppended({ first: 1, entries: full }, [{ seq: PAGE_SIZE + 1, id: 'next' }]), [{ first: PAGE_SIZE + 1, entries: [{ seq: PAGE_SIZE + 1, id: 'next' }] }]);
});

test('a pointer the last page already holds, or one before it, is not added again, and a source nothing is added to changes no page', () => {
  const last = { first: 4, entries: [{ seq: 4, id: 'a' }, { seq: 6, id: 'b' }] };
  assert.deepEqual(pagesAppended(last, [{ seq: 4, id: 'a' }, { seq: 6, id: 'b' }]), []);
  assert.deepEqual(pagesAppended(last, [{ seq: 6, id: 'b' }, { seq: 8, id: 'c' }]), [{ first: 4, entries: [...last.entries, { seq: 8, id: 'c' }] }]);
  assert.deepEqual(pagesAppended(undefined, [{ seq: 5, id: 'first' }]), [{ first: 5, entries: [{ seq: 5, id: 'first' }] }]);
});

test("a read after a place starts at the page that can hold the next pointer: the last one named at or before the place, or the first", () => {
  const names = ['1001', '1', '501', '.staging', 'x'];
  assert.deepEqual([pagesFrom(names, 0), pagesFrom(names, 500), pagesFrom(names, 501), pagesFrom(names, 2000), pagesFrom([], 3)], [[1, 501, 1001], [1, 501, 1001], [501, 1001], [1001], []]);
});

test('each member the commit touched has a head written for that commit, holding its unread and unacknowledged ids as the record gives them', () => {
  const heads = [{ member: critic, unread: [ID.toString()], unacknowledged: [ID.toString(), OTHER] }];
  const written = publicationOf(commitOfOnePost({ heads }), NO_PAGES).heads;
  assert.deepEqual(written.map(({ member, text }) => [member.toString(), parseHead(text)]), [['run/critic', { commit: 3, unread: [ID.toString()], unacknowledged: [ID.toString(), OTHER] }]]);
});

test("a member's head as of a commit is its newest head at or before it, and the heads older than that are the ones no reader through a later mark reads", () => {
  const names = ['3', '12', '7', '.staging'];
  assert.deepEqual([headAt(names, 2), headAt(names, 3), headAt(names, 11), headAt(names, 40)], [undefined, '3', '7', '12']);
  assert.deepEqual([headsBefore(names, 2), headsBefore(names, 7), headsBefore(names, 11), headsBefore(names, 12)], [[], ['3'], ['3'], ['3', '7']]);
});

test('each refusal the commit recorded is written under its request, with the commit', () => {
  const refusals = [{ owner: builder, request: 'a.json', code: 'not-granted', why: 'no' }];
  const written = publicationOf(commitOfOnePost({ refusals }), NO_PAGES).refusals;
  assert.deepEqual(written.map(({ owner, request, text }) => [owner.toString(), request, parseRefusal(text)]), [['run/builder', 'a.json', { commit: 3, code: 'not-granted', why: 'no' }]]);
});

test('the mark names the commit published, and a board with no mark reads as covering none', () => {
  assert.deepEqual(parseMark(publicationOf(commitOfOnePost(), NO_PAGES).mark), { commit: 3 });
  assert.deepEqual(parseMark(undefined), NO_MARK);
});

test('a view is replaced only by one from a later commit, and a place with none by any', () => {
  const written = JSON.stringify({ commit: 5 });
  assert.deepEqual([isLaterThan(written, 6), isLaterThan(written, 5), isLaterThan(written, 4), isLaterThan(undefined, 1)], [true, false, false, true]);
});

test('a view whose text the forwarder did not publish is refused bad-record', () => {
  const page = (entries) => JSON.stringify({ commit: 1, entries });
  const head = (fields) => JSON.stringify({ commit: 1, unread: [], unacknowledged: [], ...fields });
  const pointer = { seq: 1, id: 'y', kind: 'post', commit: 1, at: 0, length: 9 };
  const named = { id: ID.toString(), kind: 'post' };
  for (const [read, text] of [
    [parseMark, 'not json'],
    [parseMark, JSON.stringify({})],
    [parseMark, JSON.stringify({ commit: 1.5 })],
    [parseHead, head({ unread: 'x' })],
    [parseHead, head({ unacknowledged: [1] })],
    [parseHead, JSON.stringify({ commit: 1, unread: [] })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 7, why: 'no' })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 'not-granted', why: null })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 'not-granted' })],
    [parsePage, JSON.stringify({ commit: -1, entries: [] })],
    [parsePage, page('x')],
    [parsePage, page([null])],
    [parsePage, page([{ ...pointer, id: 7 }])],
    [parsePage, page([{ ...pointer, kind: 'seen' }])],
    [parsePage, page([{ ...pointer, seq: 'x' }])],
    [parsePage, page([{ ...pointer, at: -1 }])],
    [(text) => recordInLine(text, named), JSON.stringify({ seq: 1 })],
    [(text) => recordInLine(text, named), JSON.stringify({ seq: -1, record: JSON.parse(serialiseRecord(post)) })],
    [(text) => recordInLine(text, named), 'null'],
    [parsePointer, '1.2'],
    [parsePointer, '1.2.3.4'],
    [parsePointer, '1e1.0.5'],
    [parsePointer, '1.x.3'],
  ]) {
    assert.throws(() => read(text), (error) => error.code === 'bad-record', text);
  }
});
