import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { RequestError } from '@nats-io/nats-core';
import { clientOver } from '../src/nats/board-client.mjs';
import { turnTaken } from '../src/nats/revocation-turn.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { timingOf } from '../src/timing.mjs';
import { otherWorkFirst, steppedClock } from './support/values/clock.mjs';
import { apiReply, connectionFailing, storedReply } from './support/values/nats/stub-connection.mjs';

const SERVER = 'THE-SERVER';
const TURN = `$KV.issued.${SUBJECTS.revoking}`;
const LEASE = 6000;
/** Longer than the pause between two looks at a turn, and much shorter than the lease. */
const A_LOOK = 200;
/** How much of the time a case lets pass at once. */
const STEP = 10;
const WAITING = 9;

/** How many requests, at most, a waiting run makes before a lease begins and after it ends. */
const REQUESTS_BESIDE_THE_LEASE = 10;

/** A direct get's answer holding the turn's entry, `text` at the revision `seq`. */
function entryOf(text, seq) {
  const said = { 'Nats-Subject': TURN, 'Nats-Sequence': String(seq), 'Nats-Time-Stamp': '2026-12-08T10:00:00Z' };
  return { ...storedReply(TURN, text), headers: { code: 0, get: (name) => said[name] ?? '', last: (name) => said[name] ?? '', has: (name) => name in said, keys: () => Object.keys(said) } };
}

/** The server's answer to a write that names a revision the key is no longer at. */
const wrongRevision = (seq) => apiReply({ error: { code: 400, err_code: 10071, description: `wrong last sequence: ${seq}` } });

/**
 * A run waiting to take the turn on a clock the case moves. The server's record names `holder`'s
 * connection, `open` are the connections open on it, and it takes `answersIn` to answer each request.
 * `namesInstead(client)` has the record name another, as a run that took the turn first writes it.
 * `closed` is each connection closed for keeping its turn, in order, and when, since the run began.
 * `request` is called before each request is answered, and fails it by throwing.
 */
async function waitingRun({ holder, open, answersIn = 0, request = () => {} }) {
  const clock = steppedClock();
  const began = clock.now();
  const turn = { holder, seq: 1 };
  const connections = new Set(open);
  const closed = [];
  const namesInstead = (client) => Object.assign(turn, { holder: client, seq: turn.seq + 1 });
  const answering = (answer) => async (...asked) => {
    if (answersIn > 0) await clock.sleep(answersIn);
    request();
    return answer(...asked);
  };
  const board = connectionFailing({ request: answering((subject, data, options) => {
    if (subject !== TURN) return entryOf(JSON.stringify({ server: SERVER, client: turn.holder }), turn.seq);
    if (options.headers.get('Nats-Expected-Last-Subject-Sequence') !== String(turn.seq)) return wrongRevision(turn.seq);
    namesInstead(WAITING);
    return apiReply({ stream: 'KV_issued', seq: turn.seq });
  }) });
  const nc = { info: { server_id: SERVER, client_id: WAITING }, request: answering((subject, data) => {
    const { cid } = JSON.parse(data);
    if (subject.endsWith('KICK') && connections.delete(cid)) closed.push({ client: cid, after: clock.now() - began });
    return apiReply({ data: { connections: connections.has(cid) ? [{ cid }] : [] } });
  }) };
  const client = await clientOver(board, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock));
  let settled = false;
  const taken = turnTaken(client, nc, { clock, lease: LEASE }).finally(() => { settled = true; });
  taken.catch(() => {});
  const passes = async (ms, isOver = () => false) => {
    for (let left = ms; left > 0 && !isOver(); left -= STEP) {
      clock.advance(STEP);
      await otherWorkFirst();
    }
  };
  return { clock, turn, connections, closed, namesInstead, taken, passes, settles: () => passes(10 * LEASE, () => settled) };
}

test('a run that keeps its turn is closed a lease after the next one found it under way, and no look later than that, however long the server takes to answer', async () => {
  for (const answersIn of [0, 100]) {
    const run = await waitingRun({ holder: 1, open: [1], answersIn });
    await run.settles();
    await run.taken;
    const [{ client, after }, ...others] = run.closed;
    assert.deepEqual([client, others, run.turn.holder], [1, [], WAITING]);
    assert.ok(after >= LEASE && after <= LEASE + REQUESTS_BESIDE_THE_LEASE * answersIn + A_LOOK, `closed after ${after} ms, the server answering in ${answersIn}`);
  }
});

test('a run whose turn began while another waited is given a whole lease of its own, and is closed once that has passed', async () => {
  const run = await waitingRun({ holder: 1, open: [1, 2] });
  await run.passes(LEASE - A_LOOK);
  run.namesInstead(2);
  run.connections.delete(1);
  await run.settles();
  await run.taken;
  const [{ client, after }, ...others] = run.closed;
  assert.deepEqual([client, others], [2, []]);
  assert.ok(after >= 2 * LEASE - A_LOOK && after <= 2 * LEASE + A_LOOK, `closed after ${after} ms`);
});

test('a run whose connection ends while it waits for another fails, and leaves no timer', async () => {
  let ended = false;
  const run = await waitingRun({ holder: 1, open: [1], request: () => { if (ended) throw new RequestError('connection closed'); } });
  await run.passes(A_LOOK);
  assert.ok(run.clock.sleeping() > 0, 'the run waits');
  ended = true;
  await run.settles();
  await assert.rejects(run.taken, /connection closed/);
  assert.equal(run.clock.sleeping(), 0);
});
