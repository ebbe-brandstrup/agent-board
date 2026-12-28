import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { reconnecting } from '../src/nats/reconnecting.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

/** Connections that run work as given and close when `closeAll()` is called, each counted as it is made. */
function server() {
  const made = [];
  const connect = async () => {
    let closed = false;
    const connection = { isClosed: () => closed, close: async () => { closed = true; }, whileOpen: (work) => work };
    made.push(connection);
    return connection;
  };
  return { connect, made, closeAll: () => made.forEach((connection) => connection.close()) };
}

const isNoBoard = (error) => error instanceof BoardRefusal && error.code === 'no-board';

test('a failure of the work is thrown as the connection gives it, its closing included, so no reason is lost', async () => {
  const connection = reconnecting(server().connect);
  for (const failure of [new BoardRefusal('no-board', 'the connection closed'), new BoardRefusal('not-granted', 'the server refused it'), new Error('a connection that was never closed')]) {
    await assert.rejects(connection.whileOpen(async () => { throw failure; }), (error) => error === failure);
  }
});

test('a connection is made again once the one before has closed, and kept while it is open', async () => {
  const { connect, made, closeAll } = server();
  const connection = reconnecting(connect);
  await connection.whileOpen(async () => 'done');
  await connection.whileOpen(async () => 'done');
  assert.equal(made.length, 1);
  closeAll();
  assert.equal(await connection.whileOpen(async () => 'done'), 'done');
  assert.equal(made.length, 2);
});

test('work begun together while no connection is open shares the one connection made for it, so closing leaves none open', async () => {
  const { connect, made, closeAll } = server();
  const connection = reconnecting(connect);
  await connection.whileOpen(async () => 'done');
  closeAll();
  await Promise.all([connection.whileOpen(async () => 'pass'), connection.open(), connection.whileOpen(async () => 'renewal')]);
  await connection.close();
  assert.deepEqual(made.map((one) => one.isClosed()), [true, true]);
});

test('a connection that cannot be made is tried again by the next work, rather than kept as its failure', async () => {
  let attempts = 0;
  const { connect, made } = server();
  const refused = new BoardRefusal('no-board', 'connect ECONNREFUSED 127.0.0.1:4222');
  const connection = reconnecting(async () => {
    attempts += 1;
    if (attempts === 1) throw refused;
    return connect();
  });
  await assert.rejects(connection.whileOpen(async () => 'done'), refused);
  assert.equal(await connection.whileOpen(async () => 'done'), 'done');
  assert.equal(made.length, 1);
});

test('once closed, work makes no connection again and is refused no-board, as opening is', async () => {
  const { connect, made } = server();
  const connection = reconnecting(connect, 'nats://127.0.0.1:4222');
  await connection.whileOpen(async () => 'done');
  await connection.close();
  await assert.rejects(connection.whileOpen(async () => 'done'), isNoBoard);
  await assert.rejects(connection.open(), isNoBoard);
  assert.equal(made.length, 1);
});

test('closing while the connection is still being made closes it once it is made', async () => {
  const { connect, made } = server();
  let release;
  const connection = reconnecting(async () => {
    await new Promise((resolve) => { release = resolve; });
    return connect();
  });
  const opening = connection.open();
  const closing = connection.close();
  release();
  await Promise.all([opening, closing]);
  assert.deepEqual(made.map((one) => one.isClosed()), [true]);
});

/** A run asked to stop while its connection is still being made, by a server that has not answered. */
function stoppedWhileConnecting() {
  const { connect, made } = server();
  const run = new AbortController();
  const answered = Promise.withResolvers();
  const connection = reconnecting(() => answered.promise.then(connect), 'nats://127.0.0.1:4222', { signal: run.signal });
  const waiting = connection.whileOpen(async () => 'done');
  waiting.catch(() => {});
  run.abort();
  return { connection, waiting, made, answer: answered.resolve, isTheStop: (error) => error === run.signal.reason };
}

test("a run's stop ends its wait for a connection still being made, and closing it, however long the server leaves the connect unanswered", async (t) => {
  const { connection, waiting, isTheStop } = stoppedWhileConnecting();
  await assert.rejects(settles(t.signal, waiting, 'the wait ends with the run'), isTheStop);
  await settles(t.signal, connection.close(), 'closing does not wait for the connection');
});

test('a connection made after its run stopped waiting for it is closed', async (t) => {
  const { connection, waiting, made, answer, isTheStop } = stoppedWhileConnecting();
  await assert.rejects(settles(t.signal, waiting, 'the wait ends with the run'), isTheStop);
  await connection.close();
  answer();
  await eventually(t.signal, () => made.map((one) => one.isClosed()), ([closed]) => closed === true, 'the late connection is closed');
});

test("after its run's stop, work is done on a connection that is open, and none is made for it", async () => {
  const { connect, made, closeAll } = server();
  const run = new AbortController();
  const connection = reconnecting(connect, 'nats://127.0.0.1:4222', { signal: run.signal });
  await connection.open();
  run.abort();
  assert.equal(await connection.whileOpen(async () => 'the record let go'), 'the record let go');
  closeAll();
  await assert.rejects(connection.whileOpen(async () => 'done'), (error) => error === run.signal.reason);
  assert.equal(made.length, 1);
});

test("after its run's stop, letting go of what the run holds makes the one connection it needs, and is done on one being made then", async () => {
  const { connect, made, closeAll } = server();
  const run = new AbortController();
  const connection = reconnecting(connect, 'nats://127.0.0.1:4222', { signal: run.signal });
  await connection.open();
  closeAll();
  run.abort();
  assert.equal(await connection.lettingGo(async () => 'let go'), 'let go');
  assert.equal(made.length, 2);
  const stopped = stoppedWhileConnecting();
  const letting = stopped.connection.lettingGo(async () => 'let go');
  stopped.answer();
  assert.equal(await letting, 'let go');
  assert.equal(stopped.made.length, 1);
});
