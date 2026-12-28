import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { followedKey, mayBeDue, stillFollowed, undeliverableFacts, undeliverableGiven, undeliverableNow } from '../src/forwarder/undeliverable.mjs';
import { MemberId } from '../src/member-id.mjs';
import { EMPTY_WAKE_RECORD, withHandOverReleased, withWake } from '../src/wake-record.mjs';
import { BoardId } from '../src/ids.mjs';
import { at, attached, harness, newer, otherHarness, record, session, text, turnLease } from './support/values/member-records.mjs';

const BOUND = 5 * 60_000;
const [first, second] = [BoardId.parse('01JF0000000000000000000010'), BoardId.parse('01JF0000000000000000000011')];

/** A message delivered at `minutes`, holding the facts `facts` besides its delivered fact. */
const message = (minutes, facts = {}, id = first) => ({ id: id.toString(), at: text(minutes), facts: { delivered: text(minutes), ...facts } });
/** The moment just before `minutes`. */
const justBefore = (minutes) => at(minutes) - 1;
/** A wake record whose run of `run` was handed `ids` at `minutes`. */
const handed = (minutes, ids = [first], run = session) => ({ record: withWake(EMPTY_WAKE_RECORD, { session: run, ids, at: at(minutes) }, new Set()) });
const NOTHING_HANDED = Object.freeze({ record: EMPTY_WAKE_RECORD });

/** What the forwarder decides of `message` at `now`, from a member record and its wake record, the harness alive and the member granted unless the case says otherwise. */
const decidedAt = (now, { message: given = message(0), record: kept, wakes = NOTHING_HANDED, harnessLives = 'alive', granted = true } = {}) => undeliverableGiven({ message: given, record: kept, wakes, harnessLives, granted, now, bound: BOUND, turnLease });

test('A24 a message to a member with no waiter attached gets the fact once the bound has passed, with the state and since then', () => {
  const ended = record({ waiterEnded: text(1), harness });
  assert.equal(decidedAt(justBefore(6), { record: ended }), undefined);
  assert.deepEqual(decidedAt(at(6), { record: ended }), { state: 'deaf', since: text(1) });
});

test('A24 a message handed to the run its attached waiter serves and not read gets the fact once the bound has passed since the hand-over', () => {
  const listening = attached({ until: text(59) });
  assert.equal(decidedAt(justBefore(8), { record: listening, wakes: handed(3) }), undefined);
  assert.deepEqual(decidedAt(at(8), { record: listening, wakes: handed(3) }), { state: 'listening', since: text(0) });
});

test('A24 a message an attached waiter has not been handed is in reach, however long it waits', () => {
  assert.equal(decidedAt(at(50), { record: attached({ until: text(59) }) }), undefined);
});

test('A24 a message handed only to an earlier run of the member is in reach of the run its waiter serves now', () => {
  assert.equal(decidedAt(at(50), { record: attached({ until: text(59) }), wakes: handed(3, [first], newer) }), undefined);
});

test('A24 a message handed to a run another harness process holds is in reach of the attached waiter, whose process was not handed it, and one handed to its own process\'s run is not', () => {
  const handedIn = (process) => ({ record: withWake(EMPTY_WAKE_RECORD, { session, ids: [first], at: at(3), holder: process }, new Set()) });
  const listening = attached({ until: text(59) });
  assert.equal(decidedAt(at(50), { record: listening, wakes: handedIn(otherHarness) }), undefined);
  assert.deepEqual(decidedAt(at(8), { record: listening, wakes: handedIn(harness) }), { state: 'listening', since: text(0) });
});

/** A wake record whose run of another conversation than the one that serves was handed the message at `minutes`, both held by `process`. */
const handedElsewhere = (minutes, process = harness) => ({ record: withWake(EMPTY_WAKE_RECORD, { session: newer, ids: [first], at: at(minutes), holder: process }, new Set()) });
/** What the conversation that serves does meanwhile: it waits, is in a turn begun since, or has no receiver. */
const SERVING = {
  listening: attached({ until: text(59) }),
  working: attached({ until: text(59), turn: 'in', turnSince: text(17), turnUntil: text(40) }),
  deaf: record({ waiterEnded: text(17), harness }),
};

for (const [state, serving] of Object.entries(SERVING)) {
  test(`A24 a message handed to another conversation of the serving one's process and not read gets the fact as that hand-over's turn would lapse and the bound pass, the one that serves ${state}`, () => {
    assert.equal(decidedAt(justBefore(18), { record: serving, wakes: handedElsewhere(3) }), undefined);
    assert.equal(decidedAt(at(18), { record: serving, wakes: handedElsewhere(3) })?.state, state);
  });
}

test('A24 a message handed to a conversation of another process than the serving one\'s is in reach of the one that serves', () => {
  assert.equal(decidedAt(at(50), { record: SERVING.listening, wakes: handedElsewhere(3, otherHarness) }), undefined);
});

test('A24 a message released from the run that serves and handed to another conversation since is judged by that hand-over', () => {
  const once = withWake(EMPTY_WAKE_RECORD, { session, ids: [first], at: at(1), holder: harness }, new Set());
  const again = withWake(withHandOverReleased(once, { session, ids: [first], holder: harness }, new Set()), { session: newer, ids: [first], at: at(3), follows: at(1), holder: harness }, new Set());
  assert.deepEqual([justBefore(18), at(18)].map((now) => decidedAt(now, { record: SERVING.listening, wakes: { record: again } })?.state), [undefined, 'listening']);
});

test('A24 a message whose hand-over to another conversation of the process failed and was released is in reach of the one that serves', () => {
  const released = { record: withHandOverReleased(handedElsewhere(3).record, { session: newer, ids: [first], holder: harness }, new Set()) };
  assert.equal(decidedAt(at(50), { record: SERVING.listening, wakes: released }), undefined);
});

test('A24 a message handed to another conversation of a process that has ended gets the fact once the bound has passed since the process was last seen, as one handed to the conversation that serves does', () => {
  const given = { record: attached({ until: text(59), renewedAt: text(4) }), wakes: handedElsewhere(3), harnessLives: 'gone' };
  assert.equal(decidedAt(justBefore(9), given), undefined);
  assert.deepEqual(decidedAt(at(9), given), { state: 'offline', since: text(4) });
});

test('A24 a hand-over that failed and was released keeps the moment of the first hand-over, so the bound runs from it', () => {
  const released = { record: withHandOverReleased(handed(3).record, { session, ids: [first] }, new Set()) };
  assert.deepEqual(decidedAt(at(8), { record: attached({ until: text(59) }), wakes: released }), { state: 'listening', since: text(0) });
});

test('A24 a member working holds the fact back, and a lapsed turn claim does not', () => {
  const working = record({ waiterEnded: text(1), harness, turn: 'in', turnSince: text(2), turnUntil: text(30) });
  assert.equal(decidedAt(at(20), { record: working }), undefined);
  assert.deepEqual(decidedAt(at(35), { record: working }), { state: 'deaf', since: text(30) });
});

test('A24 with no layer event ever written, every out-of-reach message still gets it', () => {
  const baselineOnly = record({ waiterEnded: text(1), harness });
  const messages = [message(0, {}, first), message(2, {}, second)];
  assert.deepEqual(messages.map((one) => decidedAt(at(7), { message: one, record: baselineOnly })), [{ state: 'deaf', since: text(1) }, { state: 'deaf', since: text(1) }]);
  assert.deepEqual(messages.map((one) => decidedAt(at(7), { message: one, record: undefined })), [{ state: 'deaf' }, { state: 'deaf' }]);
});

test('A24 the bound counts from the latest of the delivery, the state\'s since and the hand-over', () => {
  const sinceAtTwo = record({ waiterEnded: text(2), harness });
  const listening = attached({ until: text(59), waiterSince: text(2) });
  const cases = [
    { latest: 'the delivery', minutes: 4, given: { message: message(4), record: sinceAtTwo } },
    { latest: "the state's since", minutes: 2, given: { message: message(0), record: sinceAtTwo } },
    { latest: 'the hand-over', minutes: 6, given: { message: message(0), record: listening, wakes: handed(6) } },
  ];
  for (const { latest, minutes, given } of cases) {
    assert.equal(decidedAt(justBefore(minutes + 5), given), undefined, `before the bound from ${latest}`);
    assert.notEqual(decidedAt(at(minutes + 5), given), undefined, `at the bound from ${latest}`);
  }
});

test('A24 a message whose read is held, or which holds an undeliverable fact already, gets none', () => {
  const ended = record({ waiterEnded: text(1), harness });
  const outcomes = [{ read: text(2) }, { undeliverable: { at: text(7), state: 'deaf' } }, { read: text(9), undeliverable: { at: text(7), state: 'deaf' } }];
  assert.deepEqual(outcomes.map((facts) => decidedAt(at(30), { message: message(0, facts), record: ended })), [undefined, undefined, undefined]);
});

test('A24 a message read before the bound gets none', () => {
  assert.equal(decidedAt(at(6), { message: message(0, { read: text(4) }), record: record({ waiterEnded: text(1), harness }) }), undefined);
});

test('A24 a waiter whose harness process is gone does not hold the fact back', () => {
  const live = attached({ until: text(59) });
  assert.equal(decidedAt(at(10), { record: live, harnessLives: 'alive' }), undefined);
  assert.deepEqual(decidedAt(at(10), { record: live, harnessLives: 'gone' }), { state: 'offline', since: text(0) });
});

test('A24 a session killed in a turn gets the fact only once the bound has passed since the turn\'s last event, which is its since', () => {
  const killedInATurn = record({ waiterEnded: text(0), harness, turn: 'in', turnSince: text(0), turnUntil: text(30), layerChangedAt: text(20) });
  const given = { message: message(0), record: killedInATurn, wakes: handed(0), harnessLives: 'gone' };
  assert.equal(decidedAt(justBefore(25), given), undefined);
  assert.deepEqual(decidedAt(at(25), given), { state: 'offline', since: text(20) });
});

test('a message to a member the grants do not define is out of reach, though a waiter of its own is attached', () => {
  assert.deepEqual(decidedAt(at(10), { record: attached({ until: text(59) }), granted: false }), { state: 'listening', since: text(0) });
});

test('a member whose wake record cannot be read can be handed nothing, so a message to it is out of reach, its bound counted from the delivery and the state\'s since', () => {
  const unreadable = { unreadable: "the member's wake record holds no whole version" };
  const live = attached({ until: text(59), waiterSince: text(3) });
  assert.equal(decidedAt(justBefore(8), { record: live, wakes: unreadable }), undefined);
  assert.deepEqual(decidedAt(at(8), { record: live, wakes: unreadable }), { state: 'listening', since: text(3) });
});

test('undeliverableNow writes nothing before the bound and the state with its since at it, and leaves out a since that is unknown', () => {
  const deafSince = { state: 'deaf', since: text(1), waiterAttached: false };
  const given = { message: message(0), handOver: undefined, handable: true, bound: BOUND, turnLease };
  assert.equal(undeliverableNow({ ...given, state: deafSince, now: justBefore(6) }), undefined);
  assert.deepEqual(undeliverableNow({ ...given, state: deafSince, now: at(6) }), { state: 'deaf', since: text(1) });
  assert.deepEqual(undeliverableNow({ ...given, state: { state: 'deaf', waiterAttached: false }, now: at(5) }), { state: 'deaf' });
});

test('A24 the facts of a pass are written by the recipient each message could not be delivered to, at the pass\'s time, for those out of reach alone', () => {
  const [deafOne, listeningOne] = [MemberId.parse('run/deaf'), MemberId.parse('run/listening')];
  const observed = new Map([
    [deafOne.toString(), { record: record({ waiterEnded: text(1), harness }), harnessLives: 'alive', wakes: NOTHING_HANDED, granted: true }],
    [listeningOne.toString(), { record: attached({ until: text(59) }), harnessLives: 'alive', wakes: NOTHING_HANDED, granted: true }],
  ]);
  const messages = [{ ...message(0, {}, first), id: first, to: deafOne }, { ...message(0, {}, second), id: second, to: listeningOne }];
  const facts = undeliverableFacts({ messages, observedOf: (member) => observed.get(member.toString()), now: at(10), bound: BOUND, turnLease });
  assert.deepEqual(facts.map(({ fact, about, by, at: when, state, since }) => [fact, about.toString(), by.toString(), when, state, since]), [['undeliverable', first.toString(), 'run/deaf', text(10), 'deaf', text(1)]]);
});

test('no message may be due its fact before the bound has passed since its delivery, whatever is observed of its recipient', () => {
  assert.equal(mayBeDue(text(0), justBefore(5), BOUND), false);
  assert.equal(mayBeDue(text(0), at(5), BOUND), true);
  const ended = record({ waiterEnded: text(0), harness });
  assert.equal(decidedAt(justBefore(5), { record: ended, granted: false, wakes: { unreadable: 'damaged' } }), undefined);
});

test('a run stops following each message whose facts it read hold an outcome, and keeps following the rest, read or not, leaving what it was given as it was', () => {
  const third = BoardId.parse('01JF0000000000000000000012');
  const followed = new Map([first, second, third].map((id) => [followedKey({ id }), { id }]));
  const read = [{ id: first, facts: { delivered: text(0), read: text(1) } }, { id: second, facts: { delivered: text(0) } }];
  const keysOf = (ids) => ids.map((id) => followedKey({ id }));
  assert.deepEqual([...stillFollowed(followed, read).keys()], keysOf([second, third]));
  assert.deepEqual([...followed.keys()], keysOf([first, second, third]));
  assert.deepEqual([...stillFollowed(followed, [{ id: third, facts: { delivered: text(0), undeliverable: { state: 'deaf' } } }]).keys()], keysOf([first, second]));
});
