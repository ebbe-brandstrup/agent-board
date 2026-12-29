import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isDecided } from '../src/forwarder/decisions.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BOARD_FORM } from '../src/board-form.mjs';
import { append, recordFor, refusalOf } from '../src/nats/record.mjs';
import { newFact, newPost, newRecurringFact } from '../src/records.mjs';
import { BoardRefusal, isOfOneMessage, ofOneMessage } from '../src/refusal.mjs';

const CHANGE_THE_FORM = 'the form of the records on a NATS board changed, so a board made before cannot be read: give BOARD_FORM in src/board-form.mjs a new value, and write the records here in the new form';

/** The records of one board, one of each kind, as a board of the form `8-prompted` holds them: written by hand, so no change to what writes them changes these. */
const HELD = {
  form: '9-owner-reads',
  records: {
    'board.id.01JDQ0000000000000000000P1': 'run/critic.01JDQ0000000000000000000P1.run.builder',
    'board.post.run/critic.01JDQ0000000000000000000P1.run.builder': '{"kind":"post","id":"01JDQ0000000000000000000P1","from":"run/builder","to":"run/critic","text":"a question","verifiedBy":"credential","at":"2026-12-08T10:00:00.000Z","thread":"01JDQ0000000000000000000P1"}',
    'board.thread.01JDQ0000000000000000000P1.01JDQ0000000000000000000P1.b30952e1821f71e4803aa629c22bc2937f88ccad.39c4383529c5b745a3e71bcd60f6e10412729529': 'run/critic.01JDQ0000000000000000000P1.run.builder',
    'board.fact.delivered.run/critic.01JDQ0000000000000000000P1.run.builder': '{"kind":"fact","id":"01JDQ0000000000000000000P1.delivered","fact":"delivered","about":"01JDQ0000000000000000000P1","by":"run/builder","at":"2026-12-08T10:00:00.000Z"}',
    'board.fact.read.run/critic.01JDQ0000000000000000000P1.run.builder': '{"kind":"fact","id":"01JDQ0000000000000000000P1.read","fact":"read","about":"01JDQ0000000000000000000P1","by":"run/critic","at":"2026-12-08T10:00:00.000Z"}',
    'board.id.01JDQ0000000000000000000P2': 'run/builder.01JDQ0000000000000000000P2.run.critic',
    'board.post.run/builder.01JDQ0000000000000000000P2.run.critic': '{"kind":"post","id":"01JDQ0000000000000000000P2","from":"run/critic","to":"run/builder","text":"an answer","verifiedBy":"credential","replyTo":"01JDQ0000000000000000000P1","at":"2026-12-08T10:00:00.000Z","thread":"01JDQ0000000000000000000P1"}',
    'board.thread.01JDQ0000000000000000000P1.01JDQ0000000000000000000P2.39c4383529c5b745a3e71bcd60f6e10412729529.b30952e1821f71e4803aa629c22bc2937f88ccad': 'run/builder.01JDQ0000000000000000000P2.run.critic',
    'board.fact.delivered.run/builder.01JDQ0000000000000000000P2.run.critic': '{"kind":"fact","id":"01JDQ0000000000000000000P2.delivered","fact":"delivered","about":"01JDQ0000000000000000000P2","by":"run/critic","at":"2026-12-08T10:00:00.000Z"}',
    'board.fact.answered.run/critic.01JDQ0000000000000000000P1.run.builder': '{"kind":"fact","id":"01JDQ0000000000000000000P1.answered","fact":"answered","about":"01JDQ0000000000000000000P1","by":"run/critic","at":"2026-12-08T10:00:00.000Z"}',
    'board.fact.undeliverable.run/builder.01JDQ0000000000000000000P2.run.critic': '{"kind":"fact","id":"01JDQ0000000000000000000P2.undeliverable","fact":"undeliverable","about":"01JDQ0000000000000000000P2","by":"run/builder","at":"2026-12-08T10:00:00.000Z","state":"deaf","since":"2026-12-08T09:00:00.000Z"}',
    'board.fact.returned.run/builder.01JDQ0000000000000000000P2.run.critic': '{"kind":"fact","id":"01JDQ0000000000000000000P2.returned","fact":"returned","about":"01JDQ0000000000000000000P2","by":"run/builder","at":"2026-12-08T10:00:00.000Z","successor":"run/critic"}',
    'board.thread.01JDQ0000000000000000000P2.01JDQ0000000000000000000P2.39c4383529c5b745a3e71bcd60f6e10412729529.b30952e1821f71e4803aa629c22bc2937f88ccad': 'run/builder.01JDQ0000000000000000000P2.run.critic',
    'board.done.run.critic.=.01JDQ0000000000000000000P2.filed.01JDQ0000000000000000000P3.json': '{"number":1}',
    'board.fact.1.run/builder.01JDQ0000000000000000000P2.run.critic': '{"kind":"fact","id":"01JDQ0000000000000000000P3","number":1,"fact":"filed","about":"01JDQ0000000000000000000P2","by":"run/critic","at":"2026-12-08T10:00:00.000Z","thread":"01JDQ0000000000000000000P2"}',
    'board.refused.run.builder.=.01JDQ0000000000000000000P3.json': '{"code":"not-granted","why":"no","ofOneMessage":true}',
  },
};

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const [question, answer, refused] = ['1', '2', '3'].map((last) => BoardId.parse(`01JDQ0000000000000000000P${last}`));
const at = '2026-12-08T10:00:00.000Z';

/** The records by their subjects, each as the fields its text holds, in whatever order, or the text itself where it is an address. */
const fieldsOf = (records) => Object.fromEntries([...records].map(([subject, text]) => [subject, text.startsWith('{') ? JSON.parse(text) : text]));

function clientOver(stored) {
  const written = async (subject, text) => { stored.set(subject, text); };
  return {
    get: async (_, subject) => (stored.has(subject) ? { string: () => stored.get(subject) } : null),
    writeOnce: written,
    batch: async (messages) => { for (const { subject, payload } of messages) await written(subject, payload); },
  };
}

test('what a NATS board records, one record of each kind, holds what its form says, and is read back from the text of that form', async () => {
  const sayFault = (subject, error) => assert.fail(`${subject}: ${error.message}. ${CHANGE_THE_FORM}`);
  const stored = new Map();
  const writing = clientOver(stored);
  const asked = newPost({ id: question, from: builder, to: critic, text: 'a question', verifiedBy: 'credential', at, threadOf: () => undefined });
  const answered = newPost({ id: answer, from: critic, to: builder, text: 'an answer', verifiedBy: 'credential', replyTo: question, at, threadOf: () => question });
  const fact = (kind, about, by) => newFact({ fact: kind, about, by, at });
  const lookUp = { addressed: (id) => (id.equals(answer) ? { from: critic, to: builder } : { from: builder, to: critic }), post: () => answered, log: () => [] };
  await append(writing, lookUp, { outcome: 'recorded', records: [asked, fact('delivered', question, builder)] });
  await append(writing, lookUp, { outcome: 'recorded', records: [fact('read', question, critic)] });
  await append(writing, lookUp, { outcome: 'recorded', records: [answered, fact('delivered', answer, critic), fact('answered', question, critic)] });
  const undeliverable = newFact({ fact: 'undeliverable', about: answer, by: builder, at, state: 'deaf', since: '2026-12-08T09:00:00.000Z' });
  await append(writing, lookUp, { outcome: 'recorded', records: [undeliverable] });
  const returned = newFact({ fact: 'returned', about: answer, by: builder, at, successor: critic });
  await append(writing, lookUp, { outcome: 'recorded', records: [returned] });
  const filed = newRecurringFact({ id: refused, number: 1, fact: 'filed', about: answer, by: critic, at, thread: answer });
  await append(writing, lookUp, { outcome: 'recorded', records: [filed] });
  await append(writing, undefined, { outcome: 'refused', owner: builder, name: `${refused}.json`, refusal: ofOneMessage(new BoardRefusal('not-granted', 'no')) });
  assert.deepEqual({ form: BOARD_FORM, records: fieldsOf(stored) }, { form: HELD.form, records: fieldsOf(Object.entries(HELD.records)) }, CHANGE_THE_FORM);

  const reading = clientOver(new Map(Object.entries(HELD.records)));
  const record = await recordFor(reading, { owner: critic, name: `${question}.read.${answer}.json` }, { filters: () => [], sayFault });
  assert.deepEqual([record.post(question), record.facts(question)], [asked, { delivered: at, read: at, answered: at }], CHANGE_THE_FORM);
  const ofAnswer = await recordFor(reading, { owner: builder, name: `${answer}.read.${refused}.json` }, { filters: () => [], sayFault });
  const { undeliverable: undeliverableRead, returned: returnedRead } = ofAnswer.facts(answer);
  assert.deepEqual([undeliverableRead, returnedRead.at, returnedRead.successor], [{ at, state: 'deaf', since: '2026-12-08T09:00:00.000Z' }, at, critic], CHANGE_THE_FORM);
  assert.deepEqual(ofAnswer.log(answer), [filed], CHANGE_THE_FORM);
  const entry = { owner: builder, name: `${refused}.json` };
  assert.equal(isDecided(await recordFor(reading, entry, { filters: () => [], sayFault }), entry), true, CHANGE_THE_FORM);
  const refusal = await refusalOf(reading, builder, entry.name);
  assert.deepEqual([refusal.code, refusal.message, isOfOneMessage(refusal)], ['not-granted', 'no', true], CHANGE_THE_FORM);
});
