import { test, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { fileRequest } from '../src/forwarder/requests.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { decidedUnder, lastWaiting } from '../src/nats/forwarding.mjs';
import { THREADS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newRecurringFact, serialiseRecord } from '../src/records.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { asAdministrator } from './support/places/nats/damaged-record.mjs';
import { asAForwarder } from './support/places/nats/decided-records.mjs';

const [owner, builder] = ['owner', 'run/builder'].map((id) => MemberId.parse(id));
const GRANTS = { members: { [owner]: { address: ['run/*'] }, [builder]: { address: [`${owner}`], project: 'agent-board', effort: 'threads' } } };
/** More facts than the server gives in one answer to a request for the last on each of many subjects, 1024. */
const PLACINGS = 1100;

/** A board the owner and the builder are on, with a forwarder, and what the owner is listed. */
async function boardOfTwo(t) {
  const board = await newNatsBoard();
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const post = async (text) => BoardId.parse(String((await board.port(`${builder}`).post({ from: builder, to: owner, text })).id));
  const listed = async () => (await board.port(`${owner}`).threads(owner, {})).threads;
  const listedAs = (holds, what) => eventually(t.signal, listed, holds, what);
  return { board, post, listed, listedAs };
}
const idsOf = (threads) => threads.map(({ id }) => String(id));

test('a move recorded by a forwarder that ended before it published it is listed once the next forwarder runs', async (t) => {
  const { board, post, listed, listedAs } = await boardOfTwo(t);
  const [first, second] = [await post('one'), await post('two')];
  await listedAs((threads) => threads.length === 2, 'both threads are listed');
  await board.stop();
  await board.port(`${builder}`).recordInTheLog(builder, { about: second, request: fileRequest({ thread: first }) });
  const sayFault = (at, error) => assert.fail(`${at}: ${error.message}`);
  const { pass } = await asAForwarder(board.server, async (client) => decidedUnder(client, {
    grants: grantsFrom(GRANTS), last: await lastWaiting(client, sayFault), issued: { since: async () => [] }, sayFault, progressed: async () => {}, stopped: () => false, now: '2026-12-25T10:00:00.000Z',
  }));
  assert.deepEqual([pass.recorded, idsOf(await listed())], [1, [`${second}`, `${first}`]]);
  await board.start();
  const [moved] = await listedAs((threads) => threads.length === 1 && String(threads[0].last) === `${second}`, 'the move is listed in both threads');
  assert.deepEqual([moved.id, moved.unread].map(String), [`${first}`, '2']);
});

test("a thread with more facts than the server gives in one answer is listed as its last one leaves it, and an entry is written only on the last its member has of the thread", async (t) => {
  const { board, post, listedAs } = await boardOfTwo(t);
  const id = await post('placed often');
  await board.stop();
  await asAdministrator(board.server, (js) => Promise.all(Array.from({ length: PLACINGS }, (_, index) => {
    const fact = newRecurringFact({ fact: 'placed', id: BoardId.fresh(systemClock), about: id, by: owner, at: '2026-12-25T10:00:00.000Z', number: index + 1, effort: `effort ${index + 1}` });
    return js.publish(SUBJECTS.fact(String(fact.number), { to: owner, id, from: builder }), serialiseRecord(fact));
  })));
  await board.start();
  await listedAs(([thread]) => thread?.effort === `effort ${PLACINGS}`, 'the last placing is listed');
  await asAForwarder(board.server, async (client) => {
    const of = SUBJECTS.threadEntryOf(owner, id);
    const { subject, seq, string } = await client.get(THREADS, of);
    const elsewhere = subject.replace('open.', 'finished.');
    assert.equal(await client.writeAfter(elsewhere, string(), { of, after: seq - 1 }), undefined);
    assert.ok(await client.writeAfter(elsewhere, string(), { of, after: seq }) > seq);
  });
});

test('a thread whose entry cannot be read is listed as its stand-in, naming how to read its posts, beside the others', async (t) => {
  const { board, post, listed, listedAs } = await boardOfTwo(t);
  const [damaged, whole] = [await post('one'), await post('two')];
  await listedAs((threads) => threads.length === 2, 'both threads are listed');
  const { subject } = await asAForwarder(board.server, (client) => client.get(THREADS, SUBJECTS.threadEntryOf(owner, damaged)));
  await asAdministrator(board.server, (js) => js.publish(subject, 'no entry'));
  const [other, standIn] = await listed();
  assert.deepEqual([String(other.id), Object.keys(standIn), String(standIn.id)], [`${whole}`, ['id', 'unreadable'], `${damaged}`]);
  assert.match(standIn.unreadable, new RegExp(`board thread ${damaged}`));
});
