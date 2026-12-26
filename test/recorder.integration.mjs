import { afterEach, beforeEach, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { publish } from '../src/local/publication.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { recordBoard } from '../src/recorder/recording.mjs';
import { openView } from '../src/recorder/view.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from './support/values/members.mjs';
import { systemTiming, virtualClock } from './support/values/clock.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { recordOnce, viewTables } from './support/places/recorder.mjs';

const [builder, critic, recorder] = [MEMBERS.builder, MEMBERS.critic, RECORDER].map((id) => MemberId.parse(id));
const newScratch = scratchFolders('board-recorder-');
const at = '2026-11-27T10:00:00.000Z';

let board;
beforeEach(async () => {
  board = await newLocalBoard();
  await board.grant(GRANTS);
  await board.grant(RECORDER_GRANTS, 'recorder');
});
afterEach(() => board.close());

/**
 * Posts from the builder to the critic, each with its delivered fact, written into the local board's
 * record and published to the views its members read, as a forwarder's pass leaves them.
 */
async function postsOnTheBoard(count) {
  const folder = boardFolder(board.folder);
  const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
  const posts = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const post = newPost({ id: BoardId.fresh(systemClock), from: builder, to: critic, text: `post ${index}`, verifiedBy: 'grants-alone', at, threadOf: () => undefined });
      await record.decide(() => ({ outcome: 'recorded', records: [post, newFact({ fact: 'delivered', about: post.id, by: builder, at })] }));
      posts.push(post);
    }
    await publish(folder, record, { now: systemTiming.clock.now });
  } finally {
    record.close();
  }
  return posts;
}

/** The ids of the messages whose spans the OTLP request bodies carry, in the order sent. */
/** The spans the bodies carry, in the order sent, each as its name and the message it is of. */
const spansIn = (bodies) => bodies.flatMap((body) => body.resourceSpans[0].scopeSpans[0].spans.map(({ name, attributes }) => ({ name, message: attributes.find(({ key }) => key === 'board.message.id').value.stringValue })));

/** The board's port, noting the position each read of the records is made after. */
function notingReads(port) {
  const afters = [];
  return { afters, port: { ...port, records: (member, options) => (afters.push(options.after), port.records(member, options)) } };
}

test("each new message's span and each new fact's is sent once, the messages' in order, and a send that fails is said and tried again at the next pass", async ({ signal }) => {
  const posts = await postsOnTheBoard(3);
  const file = path.join(await newScratch(), 'board.sqlite');
  const recording = async (send) => {
    const lines = [];
    const reads = notingReads(board.port());
    const run = recordBoard({ port: reads.port, member: recorder, file, where: board.folder, send, emit: (line) => lines.push(line), clock: virtualClock() });
    const outcome = await settles(signal, run, 'a recorder pass ends');
    return { lines, outcome, afters: reads.afters };
  };
  const failed = await recording(async () => { throw new Error('the receiver is down'); });
  assert.deepEqual(failed.outcome, { pass: { recorded: posts.length * 2, sent: 0 } });
  assert.deepEqual(failed.lines, [{ recording: board.folder, view: file }, { spans: { failed: 'the receiver is down' } }]);
  const bodies = [];
  const again = await recording(async (body) => { bodies.push(body); });
  assert.deepEqual(again.outcome, { pass: { recorded: 0, sent: posts.length * 2 } });
  assert.deepEqual(again.afters, [failed.afters.at(-1)], 'a recorder started again reads once, from where its view got to');
  assert.notEqual(failed.afters.at(-1), undefined);
  const sent = spansIn(bodies);
  assert.deepEqual(sent.filter(({ name }) => name === 'board message').map(({ message }) => message), posts.map(({ id }) => id.toString()));
  assert.deepEqual(sent.filter(({ name }) => name === 'board delivered').map(({ message }) => message).sort(), posts.map(({ id }) => id.toString()).sort());
  const view = await openView(file, { clock: virtualClock() });
  try {
    assert.equal(view.unsent(10).length, 0);
  } finally {
    view.close();
  }
});

test("a recorder given no view keeps it as board.sqlite beside the board's folder, not inside it", async () => {
  await board.start();
  const { value } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'kept beside']);
  const recorded = await recordOnce(board, {});
  const beside = path.join(path.dirname(board.folder), 'board.sqlite');
  assert.deepEqual([recorded.status, recorded.lines[0]], [0, { recording: board.folder, view: beside }]);
  assert.deepEqual(viewTables(beside).messages.map(({ id }) => id), [value.id]);
});

test('a recorder whose member the board lets post is refused may-post, and makes no view', async () => {
  const view = path.join(await newScratch(), 'board.sqlite');
  const refused = await recordOnce(board, { member: MEMBERS.builder, view });
  assert.deepEqual([refused.status, refused.lines.at(-1).refused], [1, 'may-post'], JSON.stringify(refused.lines));
  await assert.rejects(stat(view), { code: 'ENOENT' });
});
