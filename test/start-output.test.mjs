import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { FORWARDER_LOG, isStartOutput, onClaim, onEndBeforeClaim, ownStartOutput, startOutputName } from '../src/local/start-output.mjs';
import { isStaleTemporary, temporaryNameFor } from '../src/local/files.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const NOW = msOfTime('2026-12-08T10:00:00.000Z');
const STALE_AFTER_MS = 60_000;
const A = startOutputName('0123456789ab');
const B = startOutputName('ba9876543210');
const at = (name, dev, ino) => ({ name, dev, ino });

test("a start's output is named by its id, and that name is a start output's", () => {
  assert.equal(A, '.forwarder.log.start-0123456789ab');
  assert.equal(isStartOutput(A), true);
});

test('a start output is named only by an id of twelve lowercase hexadecimal digits', () => {
  for (const id of ['0123456789a', '0123456789abc', '0123456789AB', '0123456789ag', '../12345678ab', '']) {
    assert.throws(() => startOutputName(id), TypeError, id);
  }
});

test("neither the board's output file, nor a write's temporary, nor any other name is a start output", () => {
  for (const name of [FORWARDER_LOG, temporaryNameFor(FORWARDER_LOG, NOW), `${A}.tmp`, `x${A}`, '.forwarder.log.start-', 'record.sqlite']) {
    assert.equal(isStartOutput(name), false, name);
  }
});

test("a start output is never taken for a crashed write's temporary, however old, while a temporary past the staleness lease is", () => {
  assert.equal(isStaleTemporary(A, Number.MAX_SAFE_INTEGER, STALE_AFTER_MS), false);
  assert.equal(isStaleTemporary(temporaryNameFor(FORWARDER_LOG, NOW), NOW + STALE_AFTER_MS + 1, STALE_AFTER_MS), true);
});

test('a forwarder\'s own start output is the one with the device and inode of its standard output', () => {
  assert.equal(ownStartOutput({ stdout: { dev: 1, ino: 20 }, outputs: [at(A, 1, 10), at(B, 1, 20)] }), B);
});

test('a forwarder whose standard output is no start output in the board folder, as one run by hand, has none', () => {
  assert.equal(ownStartOutput({ stdout: { dev: 1, ino: 30 }, outputs: [at(A, 1, 10), at(B, 1, 20)] }), undefined);
  assert.equal(ownStartOutput({ stdout: { dev: 2, ino: 10 }, outputs: [at(A, 1, 10)] }), undefined, 'the same inode on another device');
  assert.equal(ownStartOutput({ stdout: undefined, outputs: [at(A, 1, 10)] }), undefined, 'no standard output to know');
});

test('a file that is not a start output is never a forwarder\'s own, though it has the identity of its standard output, as the board\'s output file it already made its own', () => {
  assert.equal(ownStartOutput({ stdout: { dev: 1, ino: 10 }, outputs: [at(FORWARDER_LOG, 1, 10)] }), undefined);
});

test("a forwarder that claims the board makes its own start output the board's output file, and removes every other start's", () => {
  assert.deepEqual(onClaim({ own: A, names: [FORWARDER_LOG, A, B, 'record.sqlite'] }), { keep: A, remove: [B] });
});

test('a forwarder run by hand that claims the board keeps nothing and removes every start output', () => {
  assert.deepEqual(onClaim({ own: undefined, names: [FORWARDER_LOG, A, B] }), { keep: undefined, remove: [A, B] });
});

test('a forwarder that claims the board leaves alone every file that is not a start output, of any name', () => {
  const others = [FORWARDER_LOG, temporaryNameFor(FORWARDER_LOG, NOW), 'forwarders', 'a name nobody listed'];
  assert.deepEqual(onClaim({ own: A, names: [...others, A] }), { keep: A, remove: [] });
});

const REFUSED_FOR_ITS_OWN = [new BoardRefusal('board-failed', 'EACCES'), new BoardRefusal('bad-record', 'another build'), new TypeError('a fault of its own')];
const LOST = new BoardRefusal('forwarder-running', 'held');
const LEASES = ['anothers', 'none', 'unreadable'];

test("a forwarder that ends before it claims, refused for a reason of its own while no other's lease is live, makes its output the board's output file, so the refusal is told", () => {
  for (const ended of REFUSED_FOR_ITS_OWN) assert.equal(onEndBeforeClaim({ ended, stopped: false, lease: 'none' }), 'keep', String(ended));
});

test("a forwarder that ends before it claims, refused for a reason of its own while the lease cannot be read, keeps its output, since no forwarder can hold a lease nobody can read", () => {
  for (const ended of REFUSED_FOR_ITS_OWN) assert.equal(onEndBeforeClaim({ ended, stopped: false, lease: 'unreadable' }), 'keep', String(ended));
});

test("a forwarder that ends before it claims while another's lease is live removes its output, so the winner's output file is not replaced", () => {
  for (const ended of REFUSED_FOR_ITS_OWN) assert.equal(onEndBeforeClaim({ ended, stopped: false, lease: 'anothers' }), 'remove', String(ended));
});

test('a forwarder refused because another forwarder runs removes its output, whatever the lease is read as since', () => {
  for (const lease of LEASES) assert.equal(onEndBeforeClaim({ ended: LOST, stopped: false, lease }), 'remove', lease);
});

test('a forwarder stopped before it claims removes its output, which holds no refusal to tell, whatever ended it and whatever the lease is read as', () => {
  for (const ended of [...REFUSED_FOR_ITS_OWN, LOST]) {
    for (const lease of LEASES) assert.equal(onEndBeforeClaim({ ended, stopped: true, lease }), 'remove', `${ended} ${lease}`);
  }
});
