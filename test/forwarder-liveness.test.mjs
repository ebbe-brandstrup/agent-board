import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { forwarderAskDue, forwarderRecord, hasLiveForwarder, holderDecision, inheritedFrom, isLive, leaseSlice, parseForwarderRecord, releasedRecord, serialiseForwarderRecord, stillCarried } from '../src/forwarder/liveness.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const NOW = msOfTime('2026-11-27T10:00:00.000Z');
const LEASE_MS = 2000;
/** A record written by `holder` at `writtenAt`, live for `LEASE_MS` after it. */
const recordOf = (holder, writtenAt) => forwarderRecord(holder, writtenAt, LEASE_MS, '7');

test('a board with no forwarder records has no live forwarder', () => {
  assert.equal(hasLiveForwarder([], NOW), false);
});

test('a lease is live until its expiry, and lapsed from it on', () => {
  const lease = recordOf('holder', NOW - 1000);
  assert.deepEqual([isLive(lease, NOW), isLive(lease, NOW + 999), isLive(lease, NOW + 1000), isLive(undefined, NOW)], [true, true, false, false]);
});

test('a released lease is lapsed from the moment of its release, and still names its holder and process', () => {
  const released = releasedRecord(recordOf('holder', NOW - 1000), NOW);
  assert.deepEqual([isLive(released, NOW), released.holder, released.pid], [false, 'holder', '7']);
});

test('a lease released by a run a failure ended says why, reads back as it was written, and is still released and lapsed', () => {
  const released = releasedRecord(recordOf('holder', NOW - 1000), NOW, 'the record is damaged');
  assert.deepEqual(parseForwarderRecord(serialiseForwarderRecord(released)), released);
  assert.deepEqual([released.failed, isLive(released, NOW), releasedRecord(recordOf('holder', NOW), NOW).failed], ['the record is damaged', false, undefined]);
});

test('a released lease is not live where the clock steps back after its release, and its record says when it was released', () => {
  const released = releasedRecord(recordOf('holder', NOW - 1000), NOW);
  assert.deepEqual([isLive(released, NOW - 27), isLive(released, NOW - 1000), released.released], [false, false, '2026-11-27T10:00:00.000Z']);
});

test('a wait that needs a forwarder asks for one at once, and then once each slice of the forwarder lease', () => {
  const slice = leaseSlice(LEASE_MS);
  const due = (askedAt, now) => forwarderAskDue({ askedAt, now, every: slice });
  assert.deepEqual([due(undefined, NOW), due(NOW, NOW), due(NOW, NOW + slice - 1), due(NOW, NOW + slice), due(NOW, NOW + 3 * slice)], [true, false, false, true, true]);
});

const STARTED = '1797064718.853488';
/** The process id of the forwarder that looks, which is none of the earlier holders but where a case says so. */
const LOOKER = 9999;
const running = (startedAt) => ({ running: true, startedAt });
const AT_THE_HOST = Object.freeze({ host: 'the-host', pid: 4242, startedAt: STARTED });
const EARLIER = Object.freeze({ host: 'the-host', pid: 77, startedAt: '1797064000.000001' });
/** A lease of `holder` that lapsed long ago, its process named by `identity`, carrying `predecessors` and `checked`. */
const lapsedLease = (holder, identity, carried = {}) => forwarderRecord(holder, NOW - 10 * LEASE_MS, LEASE_MS, identity === undefined ? undefined : String(identity.pid), { identity, ...carried });

test('a claim over a lapsed lease inherits its holder, and every earlier holder it had not seen gone, as forwarders that may still hold the record', () => {
  const lapsed = lapsedLease('stopped', AT_THE_HOST, { predecessors: [EARLIER] });
  assert.deepEqual(inheritedFrom(lapsed).predecessors, [EARLIER, AT_THE_HOST]);
});

test('a claim over a released lease inherits only the earlier holders: a forwarder that let its lease go holds nothing', () => {
  const released = releasedRecord(lapsedLease('ended', AT_THE_HOST, { predecessors: [EARLIER] }), NOW);
  assert.deepEqual(inheritedFrom(released).predecessors, [EARLIER]);
});

test("an earlier holder that is the looking forwarder's own process is never ended, as where forwarders run one after another in one process", () => {
  assert.equal(holderDecision(AT_THE_HOST, { host: 'the-host', pid: AT_THE_HOST.pid, observed: running(STARTED) }), 'self');
});

test("an earlier holder on another host whose process id is the looking forwarder's own is left to a forwarder there, not taken for the looking process", () => {
  assert.equal(holderDecision(AT_THE_HOST, { host: 'another-host', pid: AT_THE_HOST.pid, observed: running(STARTED) }), 'elsewhere');
});

test('a holder whose lease names no host, or a looking forwarder that cannot name its own, is left carried as elsewhere: never ended, passed over or taken for the looking process', () => {
  const unnamed = { pid: AT_THE_HOST.pid };
  for (const [recorded, host] of [[unnamed, undefined], [unnamed, 'the-host'], [AT_THE_HOST, undefined]]) {
    assert.equal(holderDecision(recorded, { host, pid: AT_THE_HOST.pid, observed: running(STARTED) }), 'elsewhere', JSON.stringify({ recorded, host }));
  }
});

test('after a look, the earlier holders carried on are those not seen gone and not the looking process: one to end, one to look at again, one elsewhere', () => {
  const holders = [1, 2, 3, 4, 5].map((pid) => ({ ...AT_THE_HOST, pid }));
  assert.deepEqual(stillCarried(holders, ['end', 'gone', 'look-again', 'self', 'elsewhere']), [holders[0], holders[2], holders[4]]);
});

test('a lapsed lease that does not name its process by host, id and start time adds no holder, and a board with no lease gives none', () => {
  const unnamed = [lapsedLease('no-start', { host: 'the-host', pid: 4242 }), lapsedLease('no-host', { pid: 4242, startedAt: STARTED }), forwarderRecord('no-process', NOW - 10 * LEASE_MS, LEASE_MS)];
  assert.deepEqual(unnamed.map((lease) => inheritedFrom(lease).predecessors), [[], [], []]);
  assert.deepEqual(inheritedFrom(undefined), { predecessors: [], checked: undefined });
});

test("the commit a lease's holder checked last carries to whoever claims it next, lapsed or released", () => {
  const lapsed = lapsedLease('stopped', AT_THE_HOST, { checked: 17 });
  assert.deepEqual([inheritedFrom(lapsed).checked, inheritedFrom(releasedRecord(lapsed, NOW)).checked], [17, 17]);
});

test('an earlier holder that still runs on this host as the process its lease recorded is ended', () => {
  assert.equal(holderDecision(AT_THE_HOST, { host: 'the-host', pid: LOOKER, observed: running(STARTED) }), 'end');
});

test('an earlier holder whose id now runs another program, or nothing, is gone, and is not carried further', () => {
  assert.deepEqual([holderDecision(AT_THE_HOST, { host: 'the-host', pid: LOOKER, observed: running('1797064718.854809') }), holderDecision(AT_THE_HOST, { host: 'the-host', pid: process.pid, observed: { running: false } })], ['gone', 'gone']);
});

test('an earlier holder whose start time this host cannot read is looked at again, and one on another host is left to a forwarder there', () => {
  assert.equal(holderDecision(AT_THE_HOST, { host: 'the-host', pid: LOOKER, observed: { unreadable: 'no start time is read here' } }), 'look-again');
  assert.equal(holderDecision(AT_THE_HOST, { host: 'another-host', pid: LOOKER, observed: running(STARTED) }), 'elsewhere');
});
