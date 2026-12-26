import { describe, test, beforeEach, afterEach } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from '../values/members.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';

const [orchestrator, builder, critic, recorder] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic, RECORDER].map((id) => MemberId.parse(id));
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/**
 * The board's records through the port, on every board: what a reader that posts nothing is given
 * from a position, in what order, and how a narrowed grant leaves its place. The refusal of the
 * records to a member that may post is the board port suite's, with the other not-granted refusals.
 *
 * Each case opens a board of its own, grants it `GRANTS` and the recorder's `RECORDER_GRANTS`, and
 * starts its forwarder.
 *
 * @param {() => Promise<{ portAs: (member: MemberId) => object, grant: (table: object, name?: string) => Promise<void>,
 *   start: () => Promise<void>, stop: () => Promise<void>, recordCopied: () => Promise<() => Promise<void>>,
 *   close: () => Promise<void> }>} openBoard opens a fresh board, as the board port suite's `openBoard` does;
 *   `recordCopied` copies the board's record and gives a function that puts the copy back, each while no
 *   forwarder runs
 */
export function recordsSuite(openBoard) {
  describe("the board's records", () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(GRANTS);
      await board.start();
    });
    afterEach(() => board.close());

    const portAs = (member) => board.portAs(member);
    const post = async (text, { from = builder, to = critic, replyTo } = {}) => {
      const { id, thread } = await portAs(from).post({ from, to, text, replyTo: replyTo === undefined ? undefined : BoardId.parse(replyTo) });
      return { id: id.toString(), thread: thread.toString() };
    };

    test('records read from the position a read gave go on to what the board recorded since, and a position the board never gave is refused bad-position', async () => {
      await board.grant(RECORDER_GRANTS, 'recorder');
      const port = portAs(recorder);
      const before = await post('before');
      const read = await drained(port);
      assert.ok(read.ids.has(before.id), [...read.ids].join(' '));
      const after = await post('after');
      const next = await drained(port, read.position);
      assert.ok(next.ids.has(after.id), [...next.ids].join(' '));
      await assert.rejects(port.records(recorder, { after: 'not a position' }), refusedAs('bad-position'));
    });

    test('a position another board gave is refused bad-position, saying it is another board\'s, by a board that holds records and by one that holds none', async () => {
      await board.grant(RECORDER_GRANTS, 'recorder');
      const another = await openBoard();
      try {
        for (const each of [GRANTS, RECORDER_GRANTS]) await another.grant(each, each === GRANTS ? undefined : 'recorder');
        await another.start();
        await post('here');
        const { position } = await drained(portAs(recorder));
        const refusal = (error) => refusedAs('bad-position')(error) && /another board/.test(error.message);
        await assert.rejects(another.portAs(recorder).records(recorder, { after: position }), refusal);
        await another.portAs(builder).post({ from: builder, to: critic, text: 'there' });
        await assert.rejects(another.portAs(recorder).records(recorder, { after: position }), refusal);
      } finally {
        await another.close();
      }
    });

    test('once an older copy of the board is put back, a position given after the copy was made is refused bad-position, saying the board is an older copy, before and after the board has gone on past it, and one given before the copy was made is read on from', async () => {
      await board.grant(RECORDER_GRANTS, 'recorder');
      await post('held by the copy');
      const { position: before } = await drained(portAs(recorder));
      await board.stop();
      const putBack = await board.recordCopied();
      await board.start();
      for (const text of ['only', 'before', 'the copy']) await post(text);
      const { position: after } = await drained(portAs(recorder), before);
      await board.stop();
      await putBack();
      await board.start();
      const since = [await post('since the copy')];
      const refused = () => assert.rejects(portAs(recorder).records(recorder, { after }), (error) => refusedAs('bad-position')(error) && /older copy/.test(error.message));
      await refused();
      for (const text of ['on', 'past', 'that', 'place']) since.push(await post(text));
      await refused();
      const { places } = await drained(portAs(recorder), before);
      assert.deepEqual([...places.keys()], since.map(({ id }) => id));
    });

    test("each post the records give carries its place in the board's order of posts, greater for each post the board stored later, and the same whether it is given with its sender's posts or its recipient's", async () => {
      await board.grant({ members: { ...RECORDER_GRANTS.members, [builder]: { address: [recorder] } } }, 'recorder');
      const question = await post('the question, to the recorder too', { to: recorder });
      const between = await post('on another thread', { from: orchestrator });
      const answer = await post('the answer', { from: critic, to: builder, replyTo: question.id });
      const { places } = await drained(portAs(recorder));
      const given = [question, between, answer].map(({ id }) => places.get(id) ?? []);
      assert.equal(given[0].length, 2, `the question is given with its sender's posts and with its recipient's: ${JSON.stringify(given)}`);
      assert.ok(given.every((each) => each.length > 0 && each.every((place) => place === each[0])), JSON.stringify(given));
      const inOrder = given.map(([place]) => place);
      assert.ok(inOrder.every(Number.isSafeInteger), JSON.stringify(inOrder));
      assert.ok(inOrder[0] < inOrder[1] && inOrder[1] < inOrder[2], JSON.stringify(inOrder));
    });

    test("records read while the grants no longer let the reader read a sender leave that sender out, and once they let it again give what the sender posted meanwhile, and nothing it gave before", async () => {
      await board.grant(RECORDER_GRANTS, 'recorder');
      const before = await post('before the narrowing', { from: orchestrator });
      const first = await drained(portAs(recorder));
      assert.ok(first.ids.has(before.id), [...first.ids].join(' '));
      await board.grant({ members: { [recorder]: { read: [builder, critic] } } }, 'recorder');
      const during = await post('while not readable', { from: orchestrator });
      const kept = await post('still readable');
      const narrowed = await drained(portAs(recorder), first.position);
      assert.deepEqual([narrowed.ids.has(kept.id), narrowed.ids.has(during.id)], [true, false], [...narrowed.ids].join(' '));
      await board.grant(RECORDER_GRANTS, 'recorder');
      const widened = await drained(portAs(recorder), narrowed.position);
      assert.deepEqual([...widened.ids].sort(), [during.id, `${during.id}.delivered`]);
    });
  });
}

/** More reads than a case's few records take to drain, so a position that never moves on fails the case rather than holding it. */
const MOST_READS = 100;

/**
 * Every record `port` gives the recorder from `after` on, read until a read gives none: their ids,
 * each place a post was given with, by its id, once for each time it was given, and the position the
 * reads end at.
 */
async function drained(port, after) {
  const ids = new Set();
  const places = new Map();
  let position = after;
  for (let reads = 0; ; reads += 1) {
    assert.ok(reads < MOST_READS, `the records were not drained in ${MOST_READS} reads`);
    const read = await port.records(recorder, { after: position });
    position = read.position;
    if (read.records.length === 0) return { ids, places, position };
    for (const record of read.records) if (record.id !== undefined) ids.add(record.id.toString());
    for (const record of read.records) if (record.kind === 'post') places.set(record.id.toString(), [...(places.get(record.id.toString()) ?? []), record.place]);
  }
}
