import { test } from 'node:test';
import assert from 'node:assert/strict';
import { submitPost, submitRead, wroteNothing } from '../src/forwarder/submission.mjs';
import { ASKS } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const closed = () => new BoardRefusal('no-board', 'the connection to the board closed');

/**
 * A submission door whose store answers from `answers`: `held` and `refusal` as the forwarder
 * leaves them, or a failure once the request is written. It counts what was written.
 */
function doorAnswering({ held = async () => undefined, refusal = async () => undefined, live = true } = {}) {
  const writes = [];
  const door = {
    held: async () => (writes.length === 0 ? undefined : held()),
    refusal: async (name) => refusal(name),
    forwarderLive: async () => live,
    write: async (name) => {
      writes.push(name);
      return { remove: async () => {} };
    },
    noForwarder: 'no forwarder runs',
  };
  return { door, writes };
}

test('a post whose wait for its outcome fails once its request is written answers queued with its id, so it is never posted twice', async () => {
  const asked = { message: BoardId.fresh() };
  const { door, writes } = doorAnswering({ held: async () => { throw closed(); } });
  await assert.rejects(submitPost(door, asked, { kind: 'post' }), (error) => {
    assert.deepEqual([error.code, error.details.id, writes.length], ['no-board', asked.message.toString(), 1]);
    assert.match(error.message, /may be on the board, where the forwarder delivers or refuses it/);
    assert.match(error.message, /connection to the board closed/);
    return true;
  });
});

test('a post the forwarder refuses answers that refusal, not queued', async () => {
  const refused = new BoardRefusal('not-granted', 'run/builder may not post to run/lead');
  const { door } = doorAnswering({ refusal: async () => refused });
  await assert.rejects(submitPost(door, { message: BoardId.fresh() }, { kind: 'post' }), (error) => error === refused);
});

test('a post whose board cannot be reached before its request is written answers that failure, with no id', async () => {
  const { door, writes } = doorAnswering();
  door.forwarderLive = async () => { throw closed(); };
  await assert.rejects(submitPost(door, { message: BoardId.fresh() }, { kind: 'post' }), (error) => {
    assert.deepEqual([error.code, error.details.id, writes.length], ['no-board', undefined, 0]);
    return true;
  });
});

test('a read whose wait for its outcome fails once its request is written answers queued', async () => {
  const asked = { message: BoardId.fresh(), fact: ASKS.read, attempt: BoardId.fresh() };
  const { door } = doorAnswering({ held: async () => { throw closed(); } });
  assert.deepEqual(await submitRead(door, asked, { kind: 'read' }), { recorded: false });
});

test('a post whose write fails as the board reports, where the request may have landed, answers queued with its id', async () => {
  const asked = { message: BoardId.fresh() };
  const { door } = doorAnswering();
  door.write = async () => { throw closed(); };
  await assert.rejects(submitPost(door, asked, { kind: 'post' }), (error) => {
    assert.deepEqual([error.code, error.details.id], ['no-board', asked.message.toString()]);
    return true;
  });
});

test('a post whose write the door refused having written nothing answers that refusal, with no id', async () => {
  const { door } = doorAnswering();
  const full = wroteNothing(new BoardRefusal('outbox-full', 'the outbox is full, so nothing was written'));
  door.write = async () => { throw full; };
  await assert.rejects(submitPost(door, { message: BoardId.fresh() }, { kind: 'post' }), (error) => error === full);
});

test('a fault in the code while waiting for a written request is not taken for a queued post', async () => {
  const fault = new TypeError('not a function');
  const { door } = doorAnswering({ held: async () => { throw fault; } });
  await assert.rejects(submitPost(door, { message: BoardId.fresh() }, { kind: 'post' }), (error) => error === fault);
});
