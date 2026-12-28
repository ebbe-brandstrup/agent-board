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
import { otherWorkFirst, virtualClock } from './support/values/clock.mjs';
import { askCounter } from './support/values/nats/ask-counter.mjs';
import { apiReply, connectionToUnreadBucket } from './support/values/nats/stub-connection.mjs';

const [builder, critic, tester, lead] = ['run/builder', 'run/critic', 'run/tester', 'run/lead'].map((id) => MemberId.parse(id));
const AT = '2026-12-25T10:00:00.000Z';
const addressOf = (index, to = critic) => ({ to, id: BoardId.parse(`01JF${String(index).padStart(22, '0')}`), from: builder });
/** The unread entries of the messages at `addresses`, oldest first, as the server holds them. */
const entriesOf = (addresses) => addresses.map((address, index) => ({ subject: `$KV.unread.${SUBJECTS.address(address)}`, seq: index + 1 }));
const clientOn = (connection) => clientOver(connection, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, virtualClock()));
/** A message as the store gives it, with the fact that returns it to the lead. */
const returnOf = (address) => ({ fact: newFact({ fact: 'returned', about: address.id, by: address.to, at: AT, successor: lead }), message: { id: address.id, to: address.to, address } });

test('messages are returned side by side, at most 50 at a time however many there are, with progress reported after each such group', async () => {
  const addresses = Array.from({ length: 120 }, (_, index) => addressOf(index));
  const connection = connectionToUnreadBucket({ entries: [] });
  const waiting = { now: 0, most: 0 };
  const client = await clientOn({ ...connection, request: async (...asking) => {
    waiting.now += 1;
    waiting.most = Math.max(waiting.most, waiting.now);
    await otherWorkFirst();
    waiting.now -= 1;
    return connection.request(...asking);
  } });
  const taken = [];
  assert.equal(await natsReturnStore(client, () => {}).append(addresses.map(returnOf), async () => { taken.push(connection.removed.length); }), 120);
  assert.deepEqual([taken, waiting.most], [[50, 100, 120], 50]);
});

test("A53 a message's return is written before its entry leaves the unread list, which it does too where the server refuses the return for a read or a return held already", async () => {
  const addresses = [1, 2, 3].map((index) => addressOf(index));
  const [, read, returned] = addresses;
  const refusals = new Map([
    [SUBJECTS.fact('returned', read), { code: 400, err_code: 10071, description: 'wrong last sequence: 1' }],
    [SUBJECTS.fact('returned', returned), { code: 503, err_code: 10077, description: 'maximum messages per subject exceeded' }],
  ]);
  const connection = connectionToUnreadBucket({ entries: [] });
  const client = await clientOn({ ...connection, request: async (subject, ...asking) => {
    const answer = await connection.request(subject, ...asking);
    return refusals.has(subject) ? apiReply({ error: refusals.get(subject), stream: 'BOARD', seq: 0 }) : answer;
  } });
  assert.equal(await natsReturnStore(client, () => {}).append(addresses.map(returnOf), async () => {}), 1);
  const asksOf = (address) => connection.asked.filter((subject) => subject.endsWith(SUBJECTS.address(address)));
  assert.deepEqual(addresses.map(asksOf), addresses.map((address) => [SUBJECTS.fact('returned', address), `$KV.unread.${SUBJECTS.address(address)}`]));
});

test('A65 the unread entries of all retired members are one listing, which asks for no message\'s text, and none is made where every one is settled', async () => {
  const messages = [addressOf(1), addressOf(2, tester)];
  const connection = connectionToUnreadBucket({ entries: entriesOf(messages) });
  const client = await clientOn(connection);
  const grants = grantsFrom({ members: { 'run/lead': {}, 'run/builder': {}, 'run/critic': { retiredTo: 'run/lead' }, 'run/tester': { retiredTo: 'run/lead' } } });
  const settled = settledRetirements();
  const aPass = () => returnedToSenders(natsReturnStore(client, () => {}), { grants, grantsNow: async () => grants, settled, now: AT, progressed: async () => {} });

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

test('a look given a bound gives the oldest messages up to it, looking on past entries that give none, and reports progress after each listing', async () => {
  const [first, second, third] = [1, 2, 3].map((index) => addressOf(index));
  const entries = [{ subject: '$KV.unread.names.no.message' }, ...entriesOf([first, second, third])].map((entry, index) => ({ ...entry, seq: index + 1 }));
  const connection = connectionToUnreadBucket({ entries });
  const { counted, progressed } = askCounter();
  const client = await clientOn(connection);
  const given = async (most) => (await natsReturnStore(client, () => {}).unreadOf([critic], progressed, most)).map(({ id }) => `${id}`);
  assert.deepEqual(await given(2), [first, second].map(({ id }) => `${id}`));
  assert.deepEqual([connection.made.map(({ opt_start_seq: from }) => from), counted.reports], [[1, 3], 2]);
  assert.equal((await given(4)).length, 3);
});
