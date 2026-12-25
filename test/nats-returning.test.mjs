import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { returnedToSenders, settledRetirements } from '../src/forwarder/returning.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { natsReturnStore } from '../src/nats/returning.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newFact } from '../src/records.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { askCounter } from './support/values/nats/ask-counter.mjs';
import { connectionToUnreadBucket } from './support/values/nats/stub-connection.mjs';

const [builder, critic, tester, lead] = ['run/builder', 'run/critic', 'run/tester', 'run/lead'].map((id) => MemberId.parse(id));
const AT = '2026-12-25T10:00:00.000Z';
const addressOf = (index, to = critic) => ({ to, id: BoardId.parse(`01JF${String(index).padStart(22, '0')}`), from: builder });
const keyOf = (address) => SUBJECTS.post(address).slice('board.post.'.length);
/** A message as the store gives it, with the fact that returns it to the lead. */
const returnOf = (address) => ({ fact: newFact({ fact: 'returned', about: address.id, by: address.to, at: AT, successor: lead }), message: { id: address.id, to: address.to, address } });

const wrongLastSequence = () => Object.assign(new Error('wrong last sequence'), { code: 10071 });

test("returning a member's messages reports progress after each, however many there are", async () => {
  const { counted, asked, progressed } = askCounter();
  const client = { writeOnce: async () => asked({ seq: 1 }), removeKey: async () => asked(undefined) };
  const decided = Array.from({ length: 30 }, (_, index) => returnOf(addressOf(index)));
  assert.equal(await natsReturnStore(client, () => {}).append(decided, progressed), 30);
  assert.deepEqual([counted.reports, counted.most], [30, 2]);
});

test("A53 a message's return is written before its entry leaves the unread list, which it does too where a read or a return of it is held already", async () => {
  const [written, read, returned] = [1, 2, 3].map((index) => addressOf(index));
  const events = [];
  const answers = new Map([[SUBJECTS.fact('returned', written), () => ({ seq: 1 })], [SUBJECTS.fact('returned', read), () => { throw wrongLastSequence(); }], [SUBJECTS.fact('returned', returned), () => undefined]]);
  const client = {
    writeOnce: async (subject, _, { expect }) => {
      events.push([subject, expect]);
      return answers.get(subject)();
    },
    removeKey: async (bucket, key) => { events.push([bucket, key]); },
  };
  assert.equal(await natsReturnStore(client, () => {}).append([written, read, returned].map(returnOf), async () => {}), 1);
  assert.deepEqual(events, [written, read, returned].flatMap((address) => [
    [SUBJECTS.fact('returned', address), { lastSubjectSequence: 0, lastSubjectSequenceSubject: SUBJECTS.fact('read', address) }],
    ['unread', keyOf(address)],
  ]));
});

test('A65 the unread entries of all retired members are one listing, which asks for no message\'s text, and none is made where every one is settled', async () => {
  const messages = [addressOf(1), addressOf(2, tester)];
  const connection = connectionToUnreadBucket({ entries: messages.map((address, index) => ({ subject: `$KV.unread.${keyOf(address)}`, seq: index + 1 })) });
  const client = await clientOver(connection, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, virtualClock()));
  const grants = grantsFrom({ members: { 'run/lead': {}, 'run/builder': {}, 'run/critic': { retiredTo: 'run/lead' }, 'run/tester': { retiredTo: 'run/lead' } } });
  const settled = settledRetirements();
  const aPass = () => returnedToSenders(natsReturnStore(client, () => {}), { grants, settled, now: AT, progressed: async () => {} });

  assert.equal(await aPass(), 2);
  assert.deepEqual(connection.made.map(({ filter_subjects: filters, headers_only: withoutText }) => [filters, withoutText]), [[['$KV.unread.run/critic.>', '$KV.unread.run/tester.>'], true]]);
  assert.deepEqual(connection.removed, messages.map(keyOf));

  connection.asked.length = 0;
  assert.equal(await aPass(), 0);
  assert.deepEqual(connection.asked, []);
});

test('an unread entry whose key names no message is said, and the others are given', async () => {
  const address = addressOf(1);
  const entries = ['names.no.message', keyOf(address)].map((key, index) => ({ subject: `$KV.unread.${key}`, seq: index + 1 }));
  const client = await clientOver(connectionToUnreadBucket({ entries }), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, virtualClock()));
  const said = [];
  const unread = await natsReturnStore(client, (at) => said.push(at)).unreadOf([critic], async () => {});
  assert.deepEqual([unread.map(({ id, to }) => [`${id}`, `${to}`]), said], [[[`${address.id}`, 'run/critic']], ['$KV.unread.names.no.message']]);
});
