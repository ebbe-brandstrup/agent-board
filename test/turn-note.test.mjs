import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { holdsWords, noteBesidePrompt } from '../src/turn-note.mjs';

const [member, owner] = ['run/critic', 'owner'].map(MemberId.parse);
const [id, second] = ['M1', 'M2'].map((letters) => letters.padStart(26, '0'));
const ask = { thread: 'A'.padStart(26, '0'), line: 'the "old" ask' };
const wake = framed({ id: BoardId.parse(ask.thread), thread: BoardId.parse(ask.thread), from: owner, text: 'hi', verifiedBy: 'os-user' }, { reader: member });
const note = (asks, ...texts) => noteBesidePrompt({ asks }, { prompts: texts.map((text, index) => ({ id: [id, second][index], text })), member, owner, board: "node '/plugin/board.mjs'" });

test('beside a prompt the owner may have typed, the agent is told its message id and the command that files it, as a shell line of its own runs the board and as this member', () => {
  const told = note([], 'bump node');
  assert.ok(told.includes(`its message id is ${id}`), told);
  assert.ok(told.includes(`node '/plugin/board.mjs' ask --as run/critic <thread|new|none> [--message ${id}]`), told);
  assert.ok(!told.includes('latest asks'), told);
});

test("the owner's latest asks are listed each on a line of its own, by thread and quoted start", () => {
  assert.ok(note([ask], 'bump node').split('\n').includes(`- ${ask.thread} "the \\"old\\" ask"`));
});

test('prompts first seen together are each told by id and start, as one ask', () => {
  const lines = note([], 'bump node', 'and npm').split('\n');
  assert.ok(lines.includes(`- ${id} "bump node"`) && lines.includes(`- ${second} "and npm"`), lines.join('\n'));
  assert.ok(lines.at(-1).includes('[--message <message id>]'));
});

test("where no prompt holds a person's words, no message id is told, and nothing at all where the owner has no ask", () => {
  assert.deepEqual([holdsWords(wake), holdsWords('bump node')], [false, true]);
  assert.equal(note([]), undefined);
  const told = note([ask]);
  assert.ok(told.includes(ask.thread) && !told.includes(id), told);
});
