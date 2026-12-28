import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { hasLeft, NOTHING_SEEN, placeNow, placeOf } from '../src/receiver/place.mjs';
import { ASKS } from '../src/receiver/receiver-asks.mjs';
import { answeredWalk } from '../src/walk.mjs';

const PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const own = { session: 'conversation-a', harness: PROCESS };
const receiver = BoardId.parse('01JDQ0000000000000000R0001');
const servedBy = (session, more = {}) => ({ session, harness: PROCESS, receiver, ...more });
/** The place at the receiver's first look, and at a later one. */
const places = (serving, more) => [true, false].map((starting) => placeOf({ serving, own, ...more, starting }));

test('a receiver takes the place of another conversation of its process that was prompted before its own, or that has left, and stands by otherwise, whether it is starting or not', () => {
  const [a, b, c] = ['conversation-a', 'conversation-b', 'conversation-c'];
  for (const serving of [servedBy(b), servedBy(b, { receiver: undefined })]) {
    for (const prompted of [[b, a], [b, a, c], [a], [a, c]]) assert.deepEqual(places(serving, { prompted }), ['takes', 'takes'], `${prompted}`);
    for (const prompted of [[a, b], [a, c, b], [b], [b, c], [c], []]) {
      assert.deepEqual(places(serving, { prompted }), ['stands-by', 'stands-by'], `${prompted}`);
      assert.deepEqual(places(serving, { prompted, isNext: true }), ['takes', 'takes'], `${prompted}, being next`);
    }
  }
});

test('as the conversation that serves leaves, a receiver gives way for one look to each conversation prompted after its own that is there still', async () => {
  const takesAtLook = async (prompted, gone) => {
    const answers = {
      [ASKS.time]: () => 0,
      [ASKS.presence]: () => servedBy('conversation-b', { servedUntil: 1 }),
      [ASKS.conversations]: () => ({ prompted, holding: [] }),
      [ASKS.says]: ({ session }) => (gone.includes(session) ? 'gone' : undefined),
    };
    const placeAt = async (left) => (await answeredWalk(placeNow({ own, leases: { presence: 3_000, turn: 20_000 }, starting: false, seen: { ...NOTHING_SEEN, left } }), answers, 'the look')).place;
    const places = await Promise.all([0, 1, 2, 3].map(placeAt));
    return places.indexOf('takes');
  };
  const order = ['conversation-a', 'conversation-c', 'conversation-d', 'conversation-b'];
  assert.equal(await takesAtLook(order, []), -1, 'the other is there');
  assert.equal(await takesAtLook(order, ['conversation-b']), 2);
  assert.equal(await takesAtLook(order, ['conversation-b', 'conversation-c']), 1);
  assert.equal(await takesAtLook(['conversation-c', 'conversation-a', 'conversation-b'], ['conversation-b']), 0);
  assert.equal(await takesAtLook(['conversation-c', 'conversation-b'], ['conversation-b']), 1, 'its own never recorded as prompted');
});

/** What `hasLeft` answers of a conversation nothing of which waited for a message since `unservedFor` ago, and whether it asked its harness about its turn. */
function leftAfter(unservedFor, says) {
  const asked = [];
  const answers = { [ASKS.time]: () => 1_000_000, [ASKS.says]: (ask) => { asked.push(ask.ofItsTurn); return says; } };
  const left = answeredWalk(hasLeft({ session: 'conversation-b', servedUntil: unservedFor === undefined ? undefined : 1_000_000 - unservedFor }, { presence: 3_000, turn: 20_000 }), answers, 'the look');
  return left.then((answer) => [answer, ...asked]);
}

test('a conversation has left as soon as its harness says it is gone; while no turn runs in it, a presence lease after a receiver of it last served; never while one runs; and a turn lease after, where its harness says nothing', async () => {
  const at = async (says) => Promise.all([-1, 2_999, 3_000, 19_999, 20_000].map((ms) => leftAfter(ms, says).then(([left]) => left)));
  assert.deepEqual(await at('gone'), [true, true, true, true, true]);
  assert.deepEqual(await at('idle'), [false, false, true, true, true]);
  assert.deepEqual(await at('running'), [false, false, false, false, false]);
  assert.deepEqual(await at(undefined), [false, false, false, false, true]);
  assert.deepEqual(await leftAfter(undefined, undefined), [true, true], 'one no receiver of which is known');
});

test("a harness is asked about a conversation's turn only once a presence lease has passed since a receiver of it served", async () => {
  assert.deepEqual([await leftAfter(2_999), await leftAfter(3_000)], [[false, false], [false, true]]);
});

test('a receiver starting takes the place of one of its own conversation, of another process or of none, and one of these armed later ends it', () => {
  const another = { ...PROCESS, pid: 4343 };
  for (const serving of [servedBy('conversation-a'), servedBy('conversation-b', { harness: another }), servedBy('conversation-b', { harness: undefined })]) {
    assert.deepEqual(places(serving, { prompted: ['conversation-b'], isNext: true }), ['takes', 'newer-receiver'], JSON.stringify(serving));
  }
  assert.deepEqual(places({}, {}), ['takes', 'not-armed']);
});
