import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { reconnecting } from '../src/nats/board-client.mjs';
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

test('work cut off by the connection closing, whether as a board refusal or as the client\'s own error, resolves to what was lost', async () => {
  const { connect } = server();
  const connection = reconnecting(connect);
  for (const error of [new BoardRefusal('no-board', 'the connection closed'), new Error('connection closed'), new Error('connect ECONNREFUSED 127.0.0.1:4222')]) {
    assert.equal(await connection.whileOpen(async () => { throw error; }, 'lost'), 'lost', error.message);
  }
});

test('any other failure of the work is the work\'s own, and is thrown', async () => {
  const connection = reconnecting(server().connect);
  const refused = new BoardRefusal('not-granted', 'the server refused it');
  await assert.rejects(connection.whileOpen(async () => { throw refused; }, 'lost'), refused);
});

test('a connection is made again once the one before has closed, and kept while it is open', async () => {
  const { connect, made, closeAll } = server();
  const connection = reconnecting(connect);
  await connection.whileOpen(async () => 'done', 'lost');
  await connection.whileOpen(async () => 'done', 'lost');
  assert.equal(made.length, 1);
  closeAll();
  assert.equal(await connection.whileOpen(async () => 'done', 'lost'), 'done');
  assert.equal(made.length, 2);
});

test('work begun together while no connection is open shares the one connection made for it, so closing leaves none open', async () => {
  const { connect, made, closeAll } = server();
  const connection = reconnecting(connect);
  await connection.whileOpen(async () => 'done', 'lost');
  closeAll();
  await Promise.all([connection.whileOpen(async () => 'pass', 'lost'), connection.open(), connection.whileOpen(async () => 'renewal', 'lost')]);
  await connection.close();
  assert.deepEqual(made.map((one) => one.isClosed()), [true, true]);
});

test('a connection that cannot be made is tried again by the next work, rather than kept as its failure', async () => {
  let attempts = 0;
  const { connect, made } = server();
  const connection = reconnecting(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('connect ECONNREFUSED 127.0.0.1:4222');
    return connect();
  });
  assert.equal(await connection.whileOpen(async () => 'done', 'lost'), 'lost');
  assert.equal(await connection.whileOpen(async () => 'done', 'lost'), 'done');
  assert.equal(made.length, 1);
});

test('once closed, work makes no connection again and resolves to what was lost, and opening is refused no-board', async () => {
  const { connect, made } = server();
  const connection = reconnecting(connect, 'nats://127.0.0.1:4222');
  await connection.whileOpen(async () => 'done', 'lost');
  await connection.close();
  assert.equal(await connection.whileOpen(async () => 'done', 'lost'), 'lost');
  await assert.rejects(connection.open(), (error) => error instanceof BoardRefusal && error.code === 'no-board');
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
