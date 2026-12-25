import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { entriesAt, entriesReplaced, entryName, hasEntryOnlyPast, placedName, placedPosts } from '../src/local/thread-views.mjs';
import { threadLabel } from '../src/thread-listing.mjs';

const id = (letter) => BoardId.parse(`01JDQ0000000000000000000${letter}0`);
const [A, B, C] = ['A', 'B', 'C'].map(id);
const entry = (commit, which) => entryName(commit, threadLabel({ id: which, thread: undefined, place: 0 }));
const at = (names, commit) => entriesAt(names, commit).map(({ name, label }) => [name, label.id]);

test("a member's entry of a thread as of a commit is its newest at or before it, and one past it is none", () => {
  const names = [entry(10, A), entry(9, A), entry(12, A), entry(2, B), entry(11, C), '.DS_Store', 'x.y'];
  assert.deepEqual(at(names, 10).sort(), [[entry(10, A), A.toString()], [entry(2, B), B.toString()]]);
  assert.deepEqual(at(names, 1), []);
});

test('the entries replaced as of a commit are those older than the one that counts there, and none past it', () => {
  assert.deepEqual(entriesReplaced([entry(2, A), entry(9, A), entry(10, A), entry(12, A), entry(1, B), entry(11, C)], 10).sort(), [entry(2, A), entry(9, A)]);
});

test('a thread with entries past a commit and none at or before it is told, as the one that counted there may have been removed', () => {
  assert.deepEqual([[entry(2, A), entry(12, A)], [entry(2, A), entry(12, B)], []].map((names) => hasEntryOnlyPast(names, 10)), [false, true, false]);
});

test("a thread's posts are read from their names in the board's order, one whose place is damaged first, and other names are none", () => {
  const names = [placedName({ place: 10, id: B }), placedName({ place: 9, id: C }), placedName({ place: -5, id: A }), '.DS_Store', '7.x'];
  assert.deepEqual(placedPosts(names).map(String), [A, C, B].map(String));
});
