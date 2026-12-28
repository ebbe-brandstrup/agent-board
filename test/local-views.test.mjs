import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { markText, pageOf, publicationOf } from '../src/local/view-publication.mjs';
import {
  badView, describesTheRecord, failedWriteComesTo, isHeldUnread, standInNamed, headAt, headsBefore, isReplacedBy, linkName, nextToCheck, NO_MARK, PAGE_SIZE, pagesFrom, parseHead, parseMark, parsePage, parsePointer, parseRefusal, recordInLine, unreadableView, ViewNotRead,
} from '../src/local/views.mjs';
import { standInFor } from '../src/unreadable.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const ID = BoardId.parse('01KCB6Y0P0000000000000000A');
const OTHER = '01KCB6Y0P0000000000000000B';
const AT = '2026-12-13T10:00:00.000Z';
/** A post whose text takes more bytes than characters, so a place in the commit file counted in characters would be wrong. */
const post = newPost({ id: ID, from: builder, to: critic, text: 'héllo ✓', verifiedBy: 'grants-alone', at: AT, threadOf: () => undefined });
const delivered = newFact({ fact: 'delivered', about: ID, by: builder, at: AT });

/** What a record's `publication` reads for commit 3, which recorded one post and its delivered fact. */
const commitOfOnePost = ({ heads = [], refusals = [], threads = [], joined = [] } = {}) => ({
  commit: 3,
  token: 'b6f1',
  posts: [{ seq: 7, commit: 3, id: ID.toString(), kind: 'post', sender: builder, recipient: critic, text: serialiseRecord(post), ordinals: { sender: 0, recipient: PAGE_SIZE + 3 } }],
  facts: [{ seq: 9, commit: 3, id: ID.toString(), kind: 'delivered', sender: builder, recipient: critic, text: serialiseRecord(delivered), ordinals: { sender: 2 * PAGE_SIZE - 1, recipient: 4 } }],
  refusals,
  heads,
  threads,
  joined,
});

/** The record a pointer names, read from the commit file's bytes as a member reads it. */
const recordAt = (commitText, { at, length }, named) => recordInLine(Buffer.from(commitText).subarray(at, at + length).toString('utf8'), named);

test("a publication writes the commit's posts and facts as one commit file named by the commit, which says the record's token for it first and then a line each with its place and its record as the record holds it", () => {
  const { commit } = publicationOf(commitOfOnePost());
  assert.equal(commit.number, 3);
  const lines = commit.text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
  assert.deepEqual(lines, [{ commit: 3, token: 'b6f1' }, { seq: 7, record: JSON.parse(serialiseRecord(post)) }, { seq: 9, record: JSON.parse(serialiseRecord(delivered)) }]);
});

test("each record is linked by its message's id and its kind to where it sits in the commit file, in bytes", () => {
  const { commit, links } = publicationOf(commitOfOnePost());
  assert.deepEqual(links.map(({ name }) => name), [linkName(ID, 'post'), linkName(ID, 'delivered')]);
  const [postAt, factAt] = links.map(({ target }) => parsePointer(target));
  assert.deepEqual([postAt.commit, recordAt(commit.text, postAt, { id: ID.toString(), kind: 'post' }).record.text], [3, 'héllo ✓']);
  assert.deepEqual([factAt.commit, recordAt(commit.text, factAt, { id: ID.toString(), kind: 'delivered' }).seq], [3, 9]);
});

test('a record the forwarder could not read is linked and paged as any other, to no bytes, and the records beside it sit where the commit file holds them', () => {
  const rows = commitOfOnePost();
  const { commit, links, pages } = publicationOf({ ...rows, posts: [{ ...rows.posts[0], text: undefined }] });
  const [postAt, factAt] = links.map(({ target }) => parsePointer(target));
  assert.deepEqual([postAt.from, postAt.to, pages.length], [builder, critic, 4]);
  assert.deepEqual([isHeldUnread(postAt), isHeldUnread(factAt), commit.text.split('\n').length], [true, false, 3]);
  assert.deepEqual(standInNamed({ id: ID.toString() }), standInFor(ID));
  assert.equal(recordAt(commit.text, factAt, { id: ID.toString(), kind: 'delivered' }).record.fact, 'delivered');
});

test('a message whose sender or recipient the record cannot say is linked without it, and is in no source of that member', () => {
  const rows = commitOfOnePost();
  const { links, pages } = publicationOf({ ...rows, posts: [{ ...rows.posts[0], recipient: undefined, text: undefined }] });
  const { from, to } = parsePointer(links[0].target);
  assert.deepEqual([from, to], [builder, undefined]);
  assert.deepEqual(pages.filter(({ source }) => source.records === 'posts').map(({ source }) => source.of), ['sender']);
});

test('a line that holds another record than the one its link or page names is refused bad-record', () => {
  const { commit, links } = publicationOf(commitOfOnePost());
  const factAt = parsePointer(links[1].target);
  for (const named of [{ id: ID.toString(), kind: 'post' }, { id: OTHER, kind: 'delivered' }]) {
    assert.throws(() => recordAt(commit.text, factAt, named), (error) => error.code === 'bad-record', JSON.stringify(named));
  }
});

test("a commit's records are held by the page of each source they belong to that their ordinal in it falls in: a post's sender's and recipient's posts, a fact's message's sender's and recipient's facts", () => {
  const { pages, pointers, commit } = publicationOf(commitOfOnePost());
  assert.deepEqual(pages.map(({ source, page }) => [source.records, source.of, source.member.toString(), page]), [
    ['posts', 'sender', 'run/builder', 0],
    ['posts', 'recipient', 'run/critic', 1],
    ['facts', 'sender', 'run/builder', 1],
    ['facts', 'recipient', 'run/critic', 0],
  ]);
  const factAt = pointers.get(linkName(ID, 'delivered'));
  assert.equal(recordAt(commit.text, factAt, { id: ID.toString(), kind: 'delivered' }).record.fact, 'delivered');
});

test("a page is named by its first record's place in the record, carries the commit of its last, and points at each record where its commit's file places it", () => {
  const entries = [{ seq: 10, id: 'a', kind: 'post', commit: 2, at: 0, length: 5 }, { seq: 14, id: 'b', kind: 'read', commit: 6, at: 40, length: 7 }];
  const page = pageOf(entries);
  assert.deepEqual([page.first, page.commit, parsePage(page.text)], [10, 6, { commit: 6, entries }]);
});

test("a read after a place starts at the page that can hold the next pointer: the last one named at or before the place, or the first", () => {
  const names = ['1001', '1', '501', '.staging', 'x'];
  assert.deepEqual([pagesFrom(names, 0), pagesFrom(names, 500), pagesFrom(names, 501), pagesFrom(names, 2000), pagesFrom([], 3)], [[1, 501, 1001], [1, 501, 1001], [501, 1001], [1001], []]);
});

test('each member the commit touched has a head written for that commit, holding its unread and unacknowledged ids as the record gives them', () => {
  const heads = [{ member: critic, unread: [ID.toString()], unacknowledged: [ID.toString(), OTHER] }];
  const written = publicationOf(commitOfOnePost({ heads })).heads;
  assert.deepEqual(written.map(({ member, text }) => [member.toString(), parseHead(text)]), [['run/critic', { commit: 3, unread: [ID.toString()], unacknowledged: [ID.toString(), OTHER] }]]);
});

test("a member's head as of a commit is its newest head at or before it, and the heads older than that are the ones no reader through a later mark reads", () => {
  const names = ['3', '12', '7', '.staging'];
  assert.deepEqual([headAt(names, 2), headAt(names, 3), headAt(names, 11), headAt(names, 40)], [undefined, '3', '7', '12']);
  assert.deepEqual([headsBefore(names, 2), headsBefore(names, 7), headsBefore(names, 11), headsBefore(names, 12)], [[], ['3'], ['3'], ['3', '7']]);
});

test("each entry of a thread the commit changed is written for its member, named by the commit, and each post the commit put in a thread is named in that thread's folder by its place", () => {
  const { threads, joined } = publicationOf(commitOfOnePost({ threads: [{ member: critic, label: 'a.label', text: 'an entry' }], joined: [{ thread: ID, id: ID, place: 7 }] }));
  assert.deepEqual([threads, joined], [[{ member: critic, name: '3.a.label', text: 'an entry' }], [{ thread: ID, name: `7.${ID}` }]]);
});

test('each refusal the commit recorded is written under its request, with the commit', () => {
  const refusals = [{ owner: builder, commit: 3, request: 'a.json', code: 'not-granted', why: 'no', ofOneMessage: true }, { owner: builder, commit: 3, request: 'b.json', code: 'not-granted', why: 'no', ofOneMessage: false }];
  const written = publicationOf(commitOfOnePost({ refusals })).refusals;
  assert.deepEqual(written.map(({ owner, request, text }) => [owner.toString(), request, parseRefusal(text)]), [
    ['run/builder', 'a.json', { commit: 3, code: 'not-granted', why: 'no', ofOneMessage: true }],
    ['run/builder', 'b.json', { commit: 3, code: 'not-granted', why: 'no', ofOneMessage: false }],
  ]);
});

test('a board with no mark reads as covering no commit', () => {
  assert.deepEqual(parseMark(undefined), NO_MARK);
});

test('a view is replaced by one from a later commit, or from its own commit where its text differs, and a place with none or with text that is no view by any', () => {
  const written = JSON.stringify({ commit: 5 });
  const replaced = (by) => isReplacedBy(written, by);
  assert.deepEqual(
    [replaced({ commit: 6, text: '{"commit":6}' }), replaced({ commit: 5, text: written }), replaced({ commit: 5, text: '{"commit":5,"entries":[]}' }), replaced({ commit: 4, text: '{"commit":4}' })],
    [true, false, true, false],
  );
  assert.deepEqual([isReplacedBy(undefined, { commit: 1, text: '{"commit":1}' }), isReplacedBy('garbage', { commit: 1, text: '{"commit":1}' })], [true, true]);
});

test("the views describe the record's history where the mark's token, and the token of the commit it says is being published, are the record's for those commits, commit 0 included, and its board is the record's, and another history otherwise", () => {
  const tokens = new Map([[0, '0d0d'], [4, 'b6f1'], [5, '5a5a']]);
  const tokenOf = (commit) => tokens.get(commit);
  assert.deepEqual(
    [
      describesTheRecord({ board: '0d0d', commit: 4, token: 'b6f1' }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 4, token: '07aa' }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 9, token: 'b6f1' }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 4 }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 9 }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 0, token: '0d0d' }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 0 }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 0, token: '07aa' }, tokenOf),
      describesTheRecord({ board: '07aa', commit: 4, token: 'b6f1' }, tokenOf),
      describesTheRecord({ commit: 4, token: 'b6f1' }, tokenOf),
    ],
    [true, false, false, false, false, true, false, false, false, false],
  );
  assert.deepEqual(
    [
      describesTheRecord({ board: '0d0d', commit: 4, token: 'b6f1', next: { commit: 5, token: '5a5a' } }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 4, token: 'b6f1', next: { commit: 5, token: 'beef' } }, tokenOf),
      describesTheRecord({ board: '0d0d', commit: 0, token: '0d0d', next: { commit: 1, token: 'beef' } }, tokenOf),
    ],
    [true, false, false],
  );
});

test("a publication mark carries its board, the token of the commit it names, and of the commit it says is being published, and one written without them reads as naming none", () => {
  const mark = { commit: 3, token: 'b6f1', board: '0d0d' };
  assert.deepEqual([parseMark(markText(mark)), parseMark('{"commit":3}')], [mark, { commit: 3 }]);
  const announcing = { ...mark, next: { commit: 4, token: '5a5a' } };
  assert.deepEqual(parseMark(markText(announcing)), announcing);
});

test('the commits below the mark are checked one at a time, from the mark down to the first, and then from the mark again', () => {
  assert.deepEqual([nextToCheck(undefined, 3), nextToCheck(3, 3), nextToCheck(2, 3), nextToCheck(1, 3), nextToCheck(5, 3), nextToCheck(undefined, 0)], [3, 2, 1, 3, 3, 0]);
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
    [parseMark, JSON.stringify({ commit: 1, token: 'b6f1', board: 7 })],
    [parseHead, head({ unread: 'x' })],
    [parseHead, head({ unacknowledged: [1] })],
    [parseHead, JSON.stringify({ commit: 1, unread: [] })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 7, why: 'no', ofOneMessage: true })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 'not-granted', why: null, ofOneMessage: true })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 'not-granted', ofOneMessage: true })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 'not-granted', why: 'no' })],
    [parseRefusal, JSON.stringify({ commit: 1, code: 'not-granted', why: 'no', ofOneMessage: 1 })],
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
    [(id) => standInNamed({ id }), 'SECRET'],
    [parsePointer, '1.2'],
    [parsePointer, '1.2.3'],
    [parsePointer, '1.2.3.4:run/builder:run/critic'],
    [parsePointer, '1e1.0.5:run/builder:run/critic'],
    [parsePointer, '1.x.3:run/builder:run/critic'],
    [parsePointer, '1.2.3:run/builder'],
    [parsePointer, '1.2.3:SECRET member:run/critic'],
  ]) {
    assert.throws(() => read(text), (error) => error instanceof ViewNotRead && error.code === 'bad-record' && !error.message.includes('SECRET'), text);
  }
});

/** A failure of the file system on `places`, as Node throws it. */
const failedOn = (code, ...places) => Object.assign(new Error(`${code}: failed`), { code, path: places[0], dest: places[1] });
const cameTo = (error, tries = 1) => failedWriteComesTo(error, { roots: ['/board/views', '/board/.views-being-made-1'], tries, most: 3 });

test('a view taken away under a write, or found lost or damaged by it, has every view published again, whichever part of the views it was and however the file system says so', () => {
  for (const error of [
    failedOn('ENOENT', '/board/views'),
    failedOn('ENOENT', '/board/views/commits'),
    failedOn('ENOENT', '/board/.views-being-made-1/commits'),
    failedOn('ENOENT', '/board/views/.staging/a.tmp', '/board/views/commits/1'),
    failedOn('ENOENT', '1.0.5:run/builder:run/critic', '/board/views/messages/a.post'),
    failedOn('EINVAL', '/board/views/.staging/a.tmp', '/board/views/members/run/critic/.heads/1'),
    failedOn('ENOTDIR', '/board/views/threads/a'),
    failedOn('EEXIST', '/board/views/members'),
    badView('the mark is not there'),
  ]) assert.equal(cameTo(error), 'publish-again', `${error.code} on ${error.path}`);
});

test('views taken away under each of the most writes in a row are kept away, which no further write puts right', () => {
  const lost = failedOn('ENOENT', '/board/views/commits');
  assert.deepEqual([1, 2, 3, 4].map((tries) => cameTo(lost, tries)), ['publish-again', 'publish-again', 'kept-away', 'kept-away']);
});

test('a write that failed for anything but a view taken away is no loss, so the views there are left as they are', () => {
  for (const error of [
    failedOn('ENOSPC', '/board/views/.staging/a.tmp'),
    failedOn('EACCES', '/board/views/commits'),
    failedOn('EIO', '/board/views/commits/1'),
    failedOn('ENOENT', '/board/forwarders/lease'),
    failedOn('ENOENT', '/board/views-set-by-hand/a'),
    failedOn('ENOENT'),
    unreadableView('/board/views/published: EACCES'),
    new TypeError('a fault of the code'),
    undefined,
  ]) assert.equal(cameTo(error), 'not-a-loss', String(error));
});
