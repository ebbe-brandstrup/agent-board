import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { entriesToWrite, labelsHeld, publishedThrough } from '../src/nats/thread-entries.mjs';

const [owner, agent] = ['owner', 'run/agent'].map((id) => MemberId.parse(id));
const thread = BoardId.parse('01JDQ0000000000000000000A0');
const [EARLIER, LATER] = [1, 2].map((place) => `open.unread.conversation.=.=.${place}.${thread}`);
const entry = (member, label, text = `${member} at ${label}`) => ({ member, label, text });
const held = (seq, { member, label, text }) => ({ seq, subject: SUBJECTS.threadEntry(member, label), text });

test('an entry held as it was computed is not written, and one that differs is written on the last the board holds of that member for the thread', () => {
  const [ofOwner, ofAgent] = [entry(owner, LATER), entry(agent, LATER)];
  assert.deepEqual(entriesToWrite(thread, [ofOwner, ofAgent], [held(4, ofOwner), held(7, entry(agent, EARLIER))]), {
    writes: [{ subject: `thread.run/agent.${LATER}`, of: `thread.run/agent.*.*.*.*.*.*.${thread}`, after: 7, text: ofAgent.text }],
    superseded: [7],
  });
  assert.deepEqual(entriesToWrite(thread, [ofOwner], []).writes.map(({ after }) => after), [0]);
});

test('an entry whose text alone changed takes the place of the one held, which is not removed a second time', () => {
  const now = entry(owner, LATER, 'now');
  assert.deepEqual(entriesToWrite(thread, [now], [held(4, entry(owner, LATER, 'then'))]), {
    writes: [{ subject: `thread.owner.${LATER}`, of: `thread.owner.*.*.*.*.*.*.${thread}`, after: 4, text: 'now' }], superseded: [],
  });
});

test('an older entry a forwarder left beside the last one is removed, whether or not the last one is written again', () => {
  const ofOwner = entry(owner, LATER);
  const left = held(3, entry(owner, EARLIER));
  assert.deepEqual(entriesToWrite(thread, [ofOwner], [held(4, ofOwner), left]), { writes: [], superseded: [3] });
});

test('an entry that cannot be read is written again', () => {
  const ofOwner = entry(owner, LATER);
  assert.deepEqual(entriesToWrite(thread, [ofOwner], [{ ...held(4, ofOwner), text: undefined }]).writes.map(({ after }) => after), [4]);
});

test('threads are published from the first record where the board keeps no readable word of how far they were', () => {
  assert.deepEqual([undefined, '', '-1', '1.5', 'x', '12'].map(publishedThrough), [0, 0, 0, 0, 0, 12]);
});

test('a thread whose entry is being put in the place of another is held once, by the later one, and a subject that names no entry is none', () => {
  const other = BoardId.parse('01JDQ0000000000000000000B0');
  const [older, newer] = [held(3, entry(owner, EARLIER)), held(9, entry(owner, LATER))];
  const labels = labelsHeld([newer, held(5, entry(owner, `open.read.aside.=.=.4.${other}`)), older, { seq: 11, subject: 'thread.owner.x' }]);
  assert.deepEqual(labels.map(({ id, place }) => [id, place]).sort(), [[`${thread}`, 2], [`${other}`, 4]]);
});
