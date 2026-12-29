import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { STREAM, THREADS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { entriesToWrite, labelsHeld, publishedThrough, threadsPublished } from '../src/nats/thread-entries.mjs';
import { grantsSnapshotHash } from '../src/thread-listing.mjs';
import { askCounter } from './support/values/nats/ask-counter.mjs';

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

const addressOf = (index) => ({ to: owner, id: BoardId.parse(`01JF${String(index).padStart(22, '0')}`), from: agent });

/**
 * A client of a board whose record holds a fact of each of `facts` messages, each
 * once in `inThreads`, and `posts` posts that were ever in any thread, of whose records nothing can be read. Each ask is counted by `asked`.
 */
function clientOfThreads({ facts, posts = 0, inThreads = [], asked }) {
  const pageOf = (stored, { from, most }) => stored.filter(({ seq }) => seq >= from).slice(0, most);
  const recorded = Array.from({ length: facts }, (_, index) => ({ subject: SUBJECTS.fact('delivered', addressOf(index)), seq: index + 1 }));
  const indexed = Array.from({ length: posts }, (_, index) => ({ subject: 'an index of posts', seq: index + 1, string: () => SUBJECTS.address(addressOf(index)) }));
  const threads = inThreads.map((id, index) => ({ subject: SUBJECTS.inThread(id, addressOf(0)), seq: index + 1 }));
  return {
    clock: { sleep: async () => {} },
    get: async () => null,
    first: async (stream, filter, from) => asked(threads.find(({ seq }) => seq >= from) ?? null),
    page: async (stream, filter, page) => asked(pageOf(filter === 'board.fact.>' ? recorded : indexed, page)),
    lastMessages: async (stream) => asked(stream === STREAM ? [{ subject: undefined, seq: undefined }] : []),
    writeAfter: async () => asked(1),
  };
}

test('looking up the threads of many facts reports progress as it goes', async () => {
  const { counted, asked, progressed } = askCounter();
  await threadsPublished(clientOfThreads({ facts: 200, asked }), { sayFault: () => {}, progressed });
  assert.ok(counted.reports >= 4 && counted.most <= 53, JSON.stringify(counted));
});

test('reading a thread of many posts reports progress after each few asks', async () => {
  const { counted, asked, progressed } = askCounter();
  await threadsPublished(clientOfThreads({ facts: 1, posts: 2000, inThreads: [thread], asked }), { sayFault: () => {}, progressed });
  assert.ok(counted.reports > 40 && counted.most <= 5, JSON.stringify(counted));
});

test('a report of progress that fails while a thread is read ends the publishing, and is not said as a fault of the thread', async () => {
  const failure = new RangeError('the renewal failed');
  const said = [];
  let reports = 0;
  const progressed = async () => { reports += 1; if (reports > 1) throw failure; };
  await assert.rejects(threadsPublished(clientOfThreads({ facts: 1, posts: 1, inThreads: [thread], asked: (answer) => answer }), { sayFault: (at) => said.push(at), progressed }), failure);
  assert.deepEqual(said, []);
});

test('A70: entriesToWrite skips emptied entries and ignores held records with no subject', () => {
  const ofOwner = entry(owner, LATER);
  const emptied = entry(agent, `emptied.read.conversation.=.=.2.${thread}`, '');
  assert.deepEqual(entriesToWrite(thread, [emptied, ofOwner], [{ seq: 2, subject: undefined, text: '' }, held(4, ofOwner)]), {
    writes: [],
    superseded: [],
  });
});

test('A70: threadsPublished returns without touching the streams when grants are not read whole', async () => {
  let called = 0;
  const client = {
    clock: { sleep: async () => {} },
    get: async () => { called += 1; return null; },
    first: async () => { called += 1; return null; },
    page: async () => { called += 1; return []; },
    lastMessages: async () => { called += 1; return []; },
    writeAfter: async () => { called += 1; return 1; },
  };
  await threadsPublished(client, { grants: { members: new Map(), faults: [{ file: 'broken.json', why: 'bad json' }] }, sayFault: () => {} });
  assert.equal(called, 0);
});

test('A70, A72: a changed grants snapshot hash re-walks from sequence 0 and writes threadsFollowed and threadsGrants', async () => {
  const grants = grantsFrom({ members: { owner: { read: ['run/agent'] }, 'run/agent': {} } });
  const writes = [];
  const pageFroms = [];
  const client = {
    clock: { sleep: async () => {} },
    get: async (stream, subject) => {
      if (stream === THREADS && subject === SUBJECTS.threadsFollowed) return { seq: 5, string: () => '100' };
      if (stream === THREADS && subject === SUBJECTS.threadsGrants) return { seq: 6, string: () => 'old-hash' };
      return null;
    },
    first: async () => null,
    page: async (stream, filter, page) => {
      if (filter === 'board.fact.>') pageFroms.push(page.from);
      return [];
    },
    lastMessages: async (stream) => (stream === STREAM ? [{ subject: undefined, seq: undefined }] : []),
    writeAfter: async (subject, text, { of, after }) => {
      writes.push({ subject, text, of, after });
      return after + 1;
    },
  };
  await threadsPublished(client, { grants, sayFault: () => {} });
  assert.deepEqual(pageFroms, [1]);
  assert.deepEqual(writes, [
    { subject: SUBJECTS.threadsFollowed, text: '0', of: SUBJECTS.threadsFollowed, after: 5 },
    { subject: SUBJECTS.threadsGrants, text: grantsSnapshotHash(grants), of: SUBJECTS.threadsGrants, after: 6 },
  ]);
});
