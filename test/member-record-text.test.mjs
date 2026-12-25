import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { parseMemberRecord, serialiseMemberRecord } from '../src/member-record.mjs';
import { memberRecordAsRead } from '../src/member-records.mjs';
import { waiter, harness, refusedAsBadRecord, text } from './support/values/member-records.mjs';

test('the record is written as JSON of its fields, and read back from that text', () => {
  const written = `{"session":"the-session","waiter":"${waiter}","until":"${text(30)}","waiterSince":"${text(0)}","harness":{"host":"the-host","pid":4242,"startedAt":"Tue Dec  1 09:59:00 2026"},"ended":"${text(20)}","layerChangedAt":"${text(9)}","turn":"in","turnSince":"${text(2)}","turnUntil":"${text(12)}"}`;
  const parsed = parseMemberRecord(written);
  assert.deepEqual(parsed, { session: 'the-session', waiter: waiter.toString(), until: text(30), waiterSince: text(0), harness, ended: text(20), layerChangedAt: text(9), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(Object.isFrozen(parsed.harness), true);
  assert.deepEqual(JSON.parse(serialiseMemberRecord(parsed)), JSON.parse(written));
  assert.deepEqual(parseMemberRecord('{"session":"the-session","turn":"out"}'), { session: 'the-session', turn: 'out' });
});

test('text that is not a record is refused bad-record', () => {
  const pid = (value) => `{"session":"s","turn":"out","harness":{"host":"h","pid":${value},"startedAt":"t"}}`;
  for (const refused of [
    'not json', '[]', '{"turn":"out"}', '{"session":"s"}', '{"session":"bad session","turn":"out"}', '{"session":"s","turn":"maybe"}',
    '{"session":"s","turn":"out","until":"yesterday"}', '{"session":"s","turn":"out","waiter":"not-an-id"}', '{"session":"s","turn":"out","extra":1}',
    '{"session":"s","turn":"in"}', `{"session":"s","turn":"in","turnSince":"${text(1)}"}`, `{"session":"s","turn":"in","turnUntil":"${text(2)}"}`,
    `{"session":"s","turn":"out","turnSince":"${text(1)}","turnUntil":"${text(2)}"}`,
    pid(0), pid(1.5), pid('"4242"'), '{"session":"s","turn":"out","harness":{"host":"h","pid":1}}', '{"session":"s","turn":"out","harness":{"host":"h","pid":1,"startedAt":"t","more":1}}',
    '{"session":"s","turn":"out","harness":{"host":"","pid":1,"startedAt":"t"}}', '{"session":"s","turn":"out","harness":[]}',
    `{"session":"s","turn":"out","waiter":"${waiter}","until":"${text(2)}","waiterEnded":"${text(2)}"}`, `{"session":"s","turn":"out","waiter":"${waiter}","waiterSince":"${text(1)}","waiterEnded":"${text(2)}"}`,
    `{"session":"s","turn":"out","waiterEnded":"${text(2)}"}`, `{"session":"s","turn":"out","waiter":"${waiter}","waiterSince":"${text(1)}"}`,
    '{"session":"s","turn":"out","layerChangedAt":1}',
  ]) {
    assert.throws(() => parseMemberRecord(refused), refusedAsBadRecord, refused);
  }
});

test("a member's record as read is the record, none where none is held, and otherwise why its text is no record, which is not thrown", () => {
  const written = '{"session":"the-session","turn":"out"}';
  assert.deepEqual(memberRecordAsRead(written), { record: parseMemberRecord(written) });
  assert.deepEqual(memberRecordAsRead(undefined), { record: undefined });
  assert.match(memberRecordAsRead('not json').unreadable, /JSON/);
});
