import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { otlpSender, otlpTarget } from '../src/recorder/otlp.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

const LEASE = 10_000;
const sender = (target, clock = systemClock) => otlpSender(target, { clock, lease: LEASE });

/** A stand-in OTLP receiver answering each request with `status`, keeping what it was sent. */
async function receiver(t, status = 200) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method, url: request.url, headers: request.headers, body });
    response.writeHead(status).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}/v1/traces`, requests };
}

test('no endpoint means no export, and an endpoint takes the Phoenix key where one is set', () => {
  assert.equal(otlpTarget({}), undefined);
  assert.equal(otlpTarget({ BOARD_OTLP_ENDPOINT: '', PHOENIX_API_KEY: 'k' }), undefined);
  assert.deepEqual(otlpTarget({ BOARD_OTLP_ENDPOINT: 'http://h/v1/traces' }), { endpoint: 'http://h/v1/traces' });
  assert.deepEqual(otlpTarget({ BOARD_OTLP_ENDPOINT: 'http://h/v1/traces', PHOENIX_API_KEY: 'k' }), { endpoint: 'http://h/v1/traces', apiKey: 'k' });
});

test('spans are posted as JSON to the endpoint itself, with the key as a bearer token where one is given', async (t) => {
  const { url, requests } = await receiver(t);
  await sender({ endpoint: url, apiKey: 'secret' })({ resourceSpans: [] });
  await sender({ endpoint: url })({ resourceSpans: [1] });
  assert.deepEqual(requests.map(({ method, url: path, headers, body }) => [method, path, headers['content-type'], headers.authorization, JSON.parse(body)]), [
    ['POST', '/v1/traces', 'application/json', 'Bearer secret', { resourceSpans: [] }],
    ['POST', '/v1/traces', 'application/json', undefined, { resourceSpans: [1] }],
  ]);
});

test('a receiver that does not take the spans, or cannot be reached, fails the send with why', async (t) => {
  const { url } = await receiver(t, 503);
  await assert.rejects(sender({ endpoint: url })({ resourceSpans: [] }), /503/);
  await assert.rejects(sender({ endpoint: 'http://127.0.0.1:1/v1/traces' })({ resourceSpans: [] }), /127\.0\.0\.1:1/);
});

test('a send the receiver does not answer before the send lease ends on the clock fails with why, and one it answers before does not', async (t) => {
  const silent = createServer(() => {});
  silent.listen(0, '127.0.0.1');
  await once(silent, 'listening');
  t.after(() => { silent.closeAllConnections(); silent.close(); });
  const endpoint = `http://127.0.0.1:${silent.address().port}/v1/traces`;
  const clock = virtualClock();
  await assert.rejects(sender({ endpoint }, clock)({ resourceSpans: [] }), /cannot be reached/);
  assert.deepEqual(clock.slept, [LEASE]);
  const { url } = await receiver(t);
  const slowClock = { now: () => 0, sleep: (ms, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) };
  await sender({ endpoint: url }, slowClock)({ resourceSpans: [] });
});
