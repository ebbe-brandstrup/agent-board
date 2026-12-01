import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconnecting } from '../src/nats/forwarding.mjs';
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
