import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GIVEN_UP, NOT_ASKED, READ_ASKS, readStep, STILL_ASKED, whyNotRead } from '../src/receiver/read-step.mjs';

const read = (id) => ({ id, answered: 'read' });
const boardRefusal = (id) => ({ id, refused: 'no-board', message: 'the server at nats://board did not answer', ofTheMessage: false });

/**
 * The read step walked with `answers`, an answer for each kind of ask by default but those a case
 * gives: everything is kept, nothing was kept before, the turn is recorded, each read is recorded and
 * the time is 0, the deadline far off where the case gives none. Returns the step's outcome and its asks, in order.
 */
function walked(input, answers = {}) {
  const given = { [READ_ASKS.time]: () => 0, [READ_ASKS.keep]: () => ({}), [READ_ASKS.held]: () => ({ ids: [] }), [READ_ASKS.turn]: () => ({}), [READ_ASKS.mark]: ({ id }) => read(id), ...answers };
  const asks = [];
  const walk = readStep({ until: 1_000_000, ...input });
  let step = walk.next();
  while (!step.done) {
    asks.push(step.value);
    step = walk.next(given[step.value.ask]?.(step.value));
  }
  return { outcome: step.value, asks };
}

const kinds = (asks) => asks.map(({ ask }) => ask).filter((ask) => ask !== READ_ASKS.time);

test("the ids shown are kept before anything waits on the board, the turn's record included, and the read source is told once they are", () => {
  const { asks } = walked({ shown: ['a'], recordsTurn: true });
  assert.deepEqual(kinds(asks), [READ_ASKS.keep, READ_ASKS.told, READ_ASKS.held, READ_ASKS.turn, READ_ASKS.mark, READ_ASKS.letGo, READ_ASKS.letGoStale]);
  assert.deepEqual(asks[0], { ask: READ_ASKS.keep, ids: ['a'] });
});

test('every id shown or kept before is asked for once, and those the board answered about their message are let go', () => {
  const { outcome, asks } = walked({ shown: ['a', 'b'] }, { [READ_ASKS.held]: () => ({ ids: ['b', 'c'] }) });
  assert.deepEqual(asks.filter(({ ask }) => ask === READ_ASKS.mark).map(({ id }) => id), ['a', 'b', 'c']);
  assert.deepEqual(asks.find(({ ask }) => ask === READ_ASKS.letGo).ids, ['a', 'b', 'c']);
  assert.deepEqual(outcome, { read: ['a', 'b', 'c'], queued: [], refused: [], kept: [] });
});

test('ids that could not be kept are still asked for, the failure said, and the read source told once every one is answered', () => {
  const { outcome, asks } = walked({ shown: ['a'] }, { [READ_ASKS.keep]: () => ({ failed: 'EACCES: permission denied' }) });
  assert.deepEqual(kinds(asks), [READ_ASKS.keep, READ_ASKS.held, READ_ASKS.mark, READ_ASKS.told, READ_ASKS.letGo, READ_ASKS.letGoStale]);
  assert.deepEqual([outcome.read, outcome.kept], [['a'], []]);
  assert.match(outcome.readFailed, /could not be kept.*EACCES/);
});

test('an id that could be neither kept nor answered is not reported kept, and the read source is not told, so it is shown again, though another was read', () => {
  const { outcome, asks } = walked({ shown: ['a', 'b'] }, { [READ_ASKS.keep]: () => ({ failed: 'ENOSPC' }), [READ_ASKS.mark]: ({ id }) => (id === 'a' ? read(id) : boardRefusal(id)) });
  assert.ok(!kinds(asks).includes(READ_ASKS.told));
  assert.deepEqual([outcome.read, outcome.kept], [['a'], []]);
});

test('ids kept before that cannot be read stop no ask of the ids shown', () => {
  const { outcome } = walked({ shown: ['a'] }, { [READ_ASKS.held]: () => ({ failed: 'EIO' }) });
  assert.deepEqual(outcome.read, ['a']);
  assert.match(outcome.readFailed, /could not be read: EIO/);
});

test('a refusal of the board keeps every id it concerned, and is given in its own words for the door to tell', () => {
  const { outcome, asks } = walked({ shown: ['a', 'b'] }, { [READ_ASKS.mark]: ({ id }) => boardRefusal(id) });
  assert.deepEqual(asks.find(({ ask }) => ask === READ_ASKS.letGo).ids, []);
  assert.deepEqual([outcome.kept, outcome.refusal], [['a', 'b'], { code: 'no-board', message: 'the server at nats://board did not answer' }]);
  assert.equal(outcome.readFailed, 'no-board: the server at nats://board did not answer');
});

test("a refusal of one message settles it, and is no refusal of the door's", () => {
  const { outcome } = walked({ shown: ['a'] }, { [READ_ASKS.mark]: ({ id }) => ({ id, refused: 'not-granted', message: 'sent to another member', ofTheMessage: true }) });
  assert.deepEqual([outcome.refused, outcome.kept, outcome.refusal], [[{ id: 'a', refused: 'not-granted' }], [], undefined]);
});

test('each ask is given the deadline, none is asked once it has come, and those left are kept, as not asked', () => {
  let now = 0;
  const { outcome, asks } = walked({ shown: ['a', 'b', 'c'], until: 1000 }, {
    [READ_ASKS.time]: () => now,
    [READ_ASKS.mark]: ({ id, until }) => { assert.equal(until, 1000); now += 600; return read(id); },
  });
  assert.deepEqual(asks.filter(({ ask }) => ask === READ_ASKS.mark).map(({ id }) => id), ['a', 'b']);
  assert.deepEqual([outcome.read, outcome.kept, outcome.readFailed, outcome.gaveUp], [['a', 'b'], ['c'], NOT_ASKED, undefined]);
});

test('an ask or a turn given up on at the deadline stays kept, and the step says it gave up so its process need not wait', () => {
  const givenUp = walked({ shown: ['a'], until: 1000 }, { [READ_ASKS.mark]: ({ id }) => ({ id, unanswered: GIVEN_UP, gaveUp: true }) });
  assert.deepEqual([givenUp.outcome.kept, givenUp.outcome.readFailed, givenUp.outcome.gaveUp], [['a'], GIVEN_UP, true]);
  const turnGivenUp = walked({ shown: [], until: 1000, recordsTurn: true }, { [READ_ASKS.turn]: ({ until }) => ({ turnFailed: `${GIVEN_UP} at ${until}`, gaveUp: true }) });
  assert.deepEqual([turnGivenUp.outcome.turnFailed, turnGivenUp.outcome.gaveUp], [`${GIVEN_UP} at 1000`, true]);
});

test('a step that records no turn asks for none, and reads kept too long are let go only once every id was asked', () => {
  const { asks } = walked({ shown: [] }, { [READ_ASKS.held]: () => ({ ids: ['old'] }) });
  assert.ok(!kinds(asks).includes(READ_ASKS.turn));
  assert.deepEqual(kinds(asks).slice(-3), [READ_ASKS.mark, READ_ASKS.letGo, READ_ASKS.letGoStale]);
});

test('an id whose earlier ask still waits on the board is not asked again, and stays kept', () => {
  const { outcome, asks } = walked({ shown: [], stillAsked: ['waiting'] }, { [READ_ASKS.held]: () => ({ ids: ['waiting', 'other'] }) });
  assert.deepEqual(asks.filter(({ ask }) => ask === READ_ASKS.mark).map(({ id }) => id), ['other']);
  assert.deepEqual([outcome.kept, outcome.readFailed], [['waiting'], STILL_ASKED]);
});

test('a read the board holds for its forwarder is reported queued, and let go as answered', () => {
  const { outcome, asks } = walked({ shown: ['a'] }, { [READ_ASKS.mark]: ({ id }) => ({ id, answered: 'queued' }) });
  assert.deepEqual([outcome.queued, asks.find(({ ask }) => ask === READ_ASKS.letGo).ids], [['a'], ['a']]);
});

test('why a read was not written is told whatever its cause, a refusal of the board included, with the reads kept', () => {
  const refused = walked({ shown: ['a'] }, { [READ_ASKS.mark]: ({ id }) => boardRefusal(id) }).outcome;
  const notKept = walked({ shown: ['a'] }, { [READ_ASKS.keep]: () => ({ failed: 'ENOSPC' }), [READ_ASKS.mark]: ({ id }) => ({ id, failed: 'closed' }) }).outcome;
  assert.match(whyNotRead(refused), /no-board: the server at nats:\/\/board did not answer; a kept on this machine/);
  assert.match(whyNotRead(notKept), /^a read was not written: the reads shown could not be kept/);
  assert.equal(whyNotRead(walked({ shown: ['a'] }).outcome), undefined);
});

test('a step with no time to end by is refused', () => {
  assert.throws(() => readStep({ shown: [], until: Infinity }).next(), RangeError);
  assert.throws(() => readStep({ shown: [] }).next(), RangeError);
});
