import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { answerOfPost, answerOfRead, TIME_LIMIT } from '../src/forwarder/submission.mjs';
import { MEANING_OF_PENDING, NO_FORWARDER, UNREACHABLE } from '../src/records.mjs';

test("a post's answer is its id and thread once the board holds it, and otherwise its id and why it waits, with the board's own reason where there is one", () => {
  assert.deepEqual(answerOfPost('M', { held: { thread: 'T' } }), { id: 'M', thread: 'T' });
  const { means: _none, ...unheard } = answerOfPost('M', { queued: 'no-forwarder' });
  assert.deepEqual(unheard, { id: 'M', queued: 'no-forwarder' });
  const { means: _lost, ...lost } = answerOfPost('M', { queued: 'unreachable', why: 'the bucket is gone' });
  assert.deepEqual(lost, { id: 'M', queued: 'unreachable', why: 'the bucket is gone' });
});

test("a read's answer names its message, with why it waits where the board does not hold the read yet, and says no meaning once it does", () => {
  assert.deepEqual(answerOfRead('M', { recorded: true }), { read: 'M' });
  const { means: _, ...lost } = answerOfRead('M', { recorded: false, queued: 'unreachable', why: 'the bucket is gone' });
  assert.deepEqual(lost, { read: 'M', queued: 'unreachable', why: 'the bucket is gone' });
});

test('a queued answer says for each reason what it means: the request is on the board, what is known of its forwarder, and whom to tell where it goes on waiting', () => {
  const told = {
    [NO_FORWARDER]: [/on the board/, /no forwarder/],
    [UNREACHABLE]: [/on the board/, /could not be seen/, /`why`/],
  };
  for (const [queued, parts] of Object.entries(told)) {
    for (const { means } of [answerOfPost('M', { queued }), answerOfRead('M', { recorded: false, queued })]) {
      for (const part of [...parts, /unless it refuses it/, /tell whoever runs the board/]) assert.match(means ?? '', part, queued);
    }
  }
});

test('a queued post says that posting it again makes a second message unless under its id, and a queued read that it need not be asked again, each with the fact that shows it done', () => {
  for (const queued of [NO_FORWARDER, UNREACHABLE]) {
    const post = answerOfPost('M', { queued }).means ?? '';
    for (const part of [/need not be posted again/, /makes a second message/, /--id/, /`board facts`.*`delivered`/]) assert.match(post, part, queued);
    const read = answerOfRead('M', { recorded: false, queued }).means ?? '';
    for (const part of [/need not be asked for again/, /`board facts`.*`read`/]) assert.match(read, part, queued);
    assert.doesNotMatch(read, /posted again/, queued);
  }
});

test('A76: a post whose time limit arrives while on the board answers pending: true with means and no queued field', () => {
  assert.deepEqual(answerOfPost('M', { queued: TIME_LIMIT }), { id: 'M', pending: true, means: MEANING_OF_PENDING });
});
