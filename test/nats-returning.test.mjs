import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { returnedToSenders, settledRetirements } from '../src/forwarder/returning.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { natsReturnStore } from '../src/nats/returning.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newFact, serialiseRecord } from '../src/records.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { askCounter } from './support/values/nats/ask-counter.mjs';
import { connectionToUnreadBucket } from './support/values/nats/stub-connection.mjs';

const [builder, critic, tester, lead] = ['run/builder', 'run/critic', 'run/tester', 'run/lead'].map((id) => MemberId.parse(id));
const AT = '2026-12-25T10:00:00.000Z';
const addressOf = (index, to = critic) => ({ to, id: BoardId.parse(`01JF${String(index).padStart(22, '0')}`), from: builder });
/** The unread entries of the messages at `addresses`, oldest first, as the server holds them. */
const entriesOf = (addresses) => addresses.map((address, index) => ({ subject: `$KV.unread.${SUBJECTS.address(address)}`, seq: index + 1 }));
const clientOn = (connection) => clientOver(connection, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, virtualClock()));
/** A message as the store gives it, with the fact that returns it to the lead. */
const returnOf = (address) => ({ fact: newFact({ fact: 'returned', about: address.id, by: address.to, at: AT, successor: lead }), message: { id: address.id, to: address.to, address } });

test("returning a member's messages reports progress after each, however many there are", async () => {
  const { counted, asked, progressed } = askCounter();
  const addresses = Array.from({ length: 30 }, (_, index) => addressOf(index));
  const connection = connectionToUnreadBucket({ entries: entriesOf(addresses) });
  const client = await clientOn({ ...connection, request: (...asking) => asked(connection.request(...asking)) });
  assert.equal(await natsReturnStore(client, () => {}).append(addresses.map(returnOf), progressed), 30);
  assert.deepEqual([counted.reports, counted.most], [30, 2]);
});

test("A53 a message's return is written before its entry leaves the unread list, which it does too where a read or a return of it is held already", async () => {
  const addresses = [1, 2, 3].map((index) => addressOf(index));
  const [written, read, returned] = addresses;
  const [returnedAt, heldBefore] = [(address) => SUBJECTS.fact('returned', address), 'written by another forwarder'];
  const stored = new Map([[SUBJECTS.fact('read', read), heldBefore], [returnedAt(returned), heldBefore]]);
  const connection = connectionToUnreadBucket({ entries: entriesOf(addresses), stored });
  assert.equal(await natsReturnStore(await clientOn(connection), () => {}).append(addresses.map(returnOf), async () => {}), 1);
  assert.deepEqual(addresses.map((address) => stored.get(returnedAt(address))), [serialiseRecord(returnOf(written).fact), undefined, heldBefore]);
  assert.deepEqual(connection.asked, addresses.flatMap((address) => [returnedAt(address), `$KV.unread.${SUBJECTS.address(address)}`]));
  assert.deepEqual(connection.removed, addresses.map(SUBJECTS.address));
});

test('A65 the unread entries of all retired members are one listing, which asks for no message\'s text, and none is made where every one is settled', async () => {
  const messages = [addressOf(1), addressOf(2, tester)];
  const connection = connectionToUnreadBucket({ entries: entriesOf(messages) });
  const client = await clientOn(connection);
  const grants = grantsFrom({ members: { 'run/lead': {}, 'run/builder': {}, 'run/critic': { retiredTo: 'run/lead' }, 'run/tester': { retiredTo: 'run/lead' } } });
  const settled = settledRetirements();
  const aPass = () => returnedToSenders(natsReturnStore(client, () => {}), { grants, settled, now: AT, progressed: async () => {} });

  assert.equal(await aPass(), 2);
  assert.deepEqual(connection.made.map(({ filter_subjects: filters, headers_only: withoutText }) => [filters, withoutText]), [[['$KV.unread.run/critic.>', '$KV.unread.run/tester.>'], true]]);
  assert.deepEqual(connection.removed, messages.map(SUBJECTS.address));

  connection.asked.length = 0;
  assert.equal(await aPass(), 0);
  assert.deepEqual(connection.asked, []);
});

test('an unread entry whose key names no message is said, and the others are given', async () => {
  const address = addressOf(1);
  const entries = [{ subject: '$KV.unread.names.no.message', seq: 1 }, { ...entriesOf([address])[0], seq: 2 }];
  const client = await clientOn(connectionToUnreadBucket({ entries }));
  const said = [];
  const unread = await natsReturnStore(client, (at) => said.push(at)).unreadOf([critic], async () => {});
  assert.deepEqual([unread.map(({ id, to }) => [`${id}`, `${to}`]), said], [[[`${address.id}`, 'run/critic']], ['$KV.unread.names.no.message']]);
});
