import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { noteBesidePrompt } from '../src/turn-note.mjs';

const [member, owner] = ['run/critic', 'owner'].map(MemberId.parse);
const id = 'M1'.padStart(26, '0');
const ask = { thread: 'A'.padStart(26, '0'), line: 'the "old" ask' };
const wake = framed({ id: BoardId.parse(ask.thread), thread: BoardId.parse(ask.thread), from: owner, text: 'hi', verifiedBy: 'os-user' }, { reader: member });
const note = (asks, text) => noteBesidePrompt({ asks }, { id, text, member, owner });

test('beside a prompt the owner may have typed, the agent is told its message id and the command that files it, as this member', () => {
  const told = note([], 'bump node');
  assert.ok(told.includes(`its message id is ${id}`), told);
  assert.ok(told.includes(`board ask <thread|new|none> --as run/critic [--message ${id}]`), told);
  assert.ok(!told.includes('latest asks'), told);
});

test("the owner's latest asks are listed each on a line of its own, by thread and quoted start", () => {
  assert.ok(note([ask], 'bump node').split('\n').includes(`- ${ask.thread} "the \\"old\\" ask"`));
});

test("beside a prompt that is the board's alone, no message id is told, and nothing at all where the owner has no ask", () => {
  assert.equal(note([], wake), undefined);
  const told = note([ask], wake);
  assert.ok(told.includes(ask.thread) && !told.includes(id), told);
});
