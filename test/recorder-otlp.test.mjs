import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { otlpTarget } from '../src/recorder/otlp.mjs';

test('no endpoint means no export, and an endpoint takes the Phoenix key where one is set', () => {
  assert.equal(otlpTarget({}), undefined);
  assert.equal(otlpTarget({ BOARD_OTLP_ENDPOINT: '', PHOENIX_API_KEY: 'k' }), undefined);
  assert.deepEqual(otlpTarget({ BOARD_OTLP_ENDPOINT: 'http://h/v1/traces' }), { endpoint: 'http://h/v1/traces' });
  assert.deepEqual(otlpTarget({ BOARD_OTLP_ENDPOINT: 'http://h/v1/traces', PHOENIX_API_KEY: 'k' }), { endpoint: 'http://h/v1/traces', apiKey: 'k' });
});
