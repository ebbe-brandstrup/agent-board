import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("a harness's session id, such as a UUID, is a session id that compares by value and writes as its text", () => {
  const id = SessionId.parse('0b6f3c1e-58d2-4a7b-9a51-2f0d7c4e9b10');
  assert.equal(id.toString(), '0b6f3c1e-58d2-4a7b-9a51-2f0d7c4e9b10');
  assert.equal(JSON.stringify({ id }), '{"id":"0b6f3c1e-58d2-4a7b-9a51-2f0d7c4e9b10"}');
  assert.ok(id.equals(SessionId.parse('0b6f3c1e-58d2-4a7b-9a51-2f0d7c4e9b10')));
  assert.ok(!id.equals(SessionId.parse('other_session')));
  assert.ok(SessionId.isSessionId(id) && !SessionId.isSessionId('0b6f3c1e'));
});

test('text that cannot name a file, an argument and a JSON value alike is refused as a bad invocation', () => {
  for (const text of ['', '.', '..', 'a/b', 'a.b', '-leading', 'with space', 'é', 'x'.repeat(129), undefined, 7]) {
    assert.throws(() => SessionId.parse(text), refusedAs('bad-invocation'), JSON.stringify(text));
  }
  assert.equal(SessionId.parse('x'.repeat(128)).toString().length, 128);
});

test('session ids that differ are not deep-equal, and equal ones are, so a comparison of what holds them compares them', () => {
  assert.notDeepStrictEqual(SessionId.parse('one'), SessionId.parse('other'));
  assert.deepStrictEqual(SessionId.parse('one'), SessionId.parse('one'));
});
