import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { factsShownTo, isShownTo, messageShownTo, refuseMarkUnlessRecipient } from '../src/forwarder/message-shown.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal, isOfOneMessage } from '../src/refusal.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { recordOf } from './support/values/record-lookup.mjs';

const { orchestrator, builder, critic, outsider } = Object.fromEntries(Object.entries(MEMBERS).map(([name, id]) => [name, MemberId.parse(id)]));
const undefinedReader = MemberId.parse('run/nobody');
const grants = grantsFrom(GRANTS);
const [SENT, ABSENT] = ['01JDQ0000000000000000000P1', '01JDQ0000000000000000000P2'].map((text) => BoardId.parse(text));
const at = '2026-12-08T10:00:00.000Z';

/** A post from the critic to the builder, which the orchestrator is granted to read and the outsider is not. */
const post = newPost({ id: SENT, from: critic, to: builder, text: 'between us', verifiedBy: 'grants-alone', at, threadOf: () => undefined });
const records = [post, newFact({ fact: 'delivered', about: SENT, by: critic, at }), newFact({ fact: 'read', about: SENT, by: builder, at })];

/** The record as a decision looks it up by key, holding the critic's post and its facts. */
const record = recordOf(records);

/** What a call answers, or the code and why of what it throws, so two answers compare whole. */
const answerOf = (call) => {
  try {
    return { answered: call() };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { refused: error.code, why: error.message };
  }
};
/** What a call throws. */
const thrownBy = (call) => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return assert.fail('it threw nothing');
};
/** An answer with the message id it names written as `<id>`, so answers about two ids compare. */
const withoutId = (answer, id) => JSON.parse(JSON.stringify(answer).replaceAll(id.toString(), '<id>'));

test("a message is shown whole to its recipient, its sender and a reader granted its sender's traffic", () => {
  for (const reader of [builder, critic, orchestrator]) assert.equal(messageShownTo(grants, reader, post, SENT), post, reader.toString());
});

test('a message the board does not hold is refused as unknown-message, naming its id', () => {
  assert.deepEqual(answerOf(() => messageShownTo(grants, critic, undefined, ABSENT)), { refused: 'unknown-message', why: `the board holds no message ${ABSENT}` });
});

test("a reader neither party to a message nor granted its sender's traffic, or one the grants do not define, is answered exactly as for an id the board does not hold", () => {
  for (const reader of [outsider, undefinedReader]) {
    const hidden = answerOf(() => messageShownTo(grants, reader, post, SENT));
    assert.equal(hidden.refused, 'unknown-message', reader.toString());
    assert.deepEqual(withoutId(hidden, SENT), withoutId(answerOf(() => messageShownTo(grants, reader, undefined, ABSENT)), ABSENT), reader.toString());
  }
});

test('the facts of a message are given to each reader it is shown to', () => {
  for (const reader of [builder, critic, orchestrator]) assert.deepEqual(factsShownTo(grants, reader, record, SENT), { delivered: at, read: at }, reader.toString());
});

test("A54 a returned message is shown whole to its sender's reader and to its recipient, its fact naming the successor", () => {
  const returned = recordOf([post, newFact({ fact: 'returned', about: SENT, by: builder, at, successor: orchestrator })]);
  for (const reader of [orchestrator, builder]) {
    assert.equal(messageShownTo(grants, reader, returned.post(SENT), SENT).text, 'between us', reader.toString());
    assert.deepEqual(factsShownTo(grants, reader, returned, SENT).returned?.successor, orchestrator, reader.toString());
  }
});

test('the facts of a message its reader may not read are answered exactly as those of a message the board does not hold', () => {
  for (const reader of [outsider, undefinedReader]) {
    assert.deepEqual(factsShownTo(grants, reader, record, SENT), {}, reader.toString());
    assert.deepEqual(factsShownTo(grants, reader, record, SENT), factsShownTo(grants, reader, record, ABSENT), reader.toString());
  }
});

test("a message's recipient may mark it read", () => {
  assert.doesNotThrow(() => refuseMarkUnlessRecipient(grants, builder, post, SENT));
});

test('a read by a reader the message is shown to and was not sent to is refused as not-granted, naming the message and the reader', () => {
  for (const reader of [critic, orchestrator]) {
    assert.deepEqual(answerOf(() => refuseMarkUnlessRecipient(grants, reader, post, SENT)), { refused: 'not-granted', why: `${SENT} is not a message the board delivered to ${reader}` }, reader.toString());
  }
});

test('a read of a message the board does not hold, or by a reader it is not shown to, is refused exactly as unknown-message', () => {
  const absent = answerOf(() => refuseMarkUnlessRecipient(grants, builder, undefined, ABSENT));
  assert.deepEqual(absent, { refused: 'unknown-message', why: `the board holds no message ${ABSENT}` });
  for (const reader of [outsider, undefinedReader]) {
    assert.deepEqual(withoutId(answerOf(() => refuseMarkUnlessRecipient(grants, reader, post, SENT)), SENT), withoutId(absent, ABSENT), reader.toString());
  }
});

test('a refusal of a read says it is of the one message, where the message was sent to another and where the board does not hold it', () => {
  for (const [reader, held, id] of [[critic, post, SENT], [builder, undefined, ABSENT]]) assert.ok(isOfOneMessage(thrownBy(() => refuseMarkUnlessRecipient(grants, reader, held, id))), id.toString());
});

test("A56 an inbox grant shows a message to its recipient's reader, and does not let that reader mark it read", () => {
  const { members } = GRANTS;
  const granting = grantsFrom({ members: { ...members, [MEMBERS.outsider]: { inbox: [MEMBERS.builder] } } });
  assert.equal(isShownTo(granting, outsider, post), true);
  assert.throws(() => refuseMarkUnlessRecipient(granting, outsider, post, SENT), (error) => error instanceof BoardRefusal && error.code === 'not-granted');
});

test("A56 neither an inbox grant on a message's sender nor a read grant on its recipient shows the message", () => {
  for (const grant of [{ inbox: [MEMBERS.critic] }, { read: [MEMBERS.builder] }]) {
    const granting = grantsFrom({ members: { ...GRANTS.members, [MEMBERS.outsider]: grant } });
    assert.equal(isShownTo(granting, outsider, post), false, JSON.stringify(grant));
  }
});
