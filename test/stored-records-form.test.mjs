import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BOARD_FORM } from '../src/board-form.mjs';
import { applyBaseline, applyLayer } from '../src/member-events.mjs';
import { parseMemberRecord, serialiseMemberRecord } from '../src/member-record.mjs';
import { EMPTY_WAKE_RECORD, parseWakeRecord, serialiseWakeRecord, withRunStarted, withWake } from '../src/wake-record.mjs';
import { at, harness, session, turnLease, waiter } from './support/values/member-records.mjs';

const CHANGE_THE_FORM = "the form of a member's record or wake record changed, so a board made before cannot be read: give BOARD_FORM in src/board-form.mjs a new value, and write the records here in the new form";

const POST_ID = '01JDQ0000000000000000000P1';
const HARNESS = { host: 'the-host', pid: 4242, startedAt: 'Tue Dec  1 09:59:00 2026' };

/**
 * A member's record and wake record, each with every field the board stores, as a board of the form
 * `7-returned` holds them on either board: written by hand, so no change to what writes them changes these.
 */
const HELD = {
  form: '7-returned',
  armedInTurn: `{"session":"the-session","waiter":"01JF0000000000000000000000","until":"2026-12-01T10:30:00.000Z","waiterSince":"2026-12-01T10:00:00.000Z","renewedAt":"2026-12-01T10:00:00.000Z","harness":${JSON.stringify(HARNESS)},"turn":"in","turnSince":"2026-12-01T10:01:00.000Z","turnUntil":"2026-12-01T10:11:00.000Z","turnHarness":${JSON.stringify(HARNESS)},"layerChangedAt":"2026-12-01T10:01:00.000Z"}`,
  ended: `{"session":"the-session","waiter":"01JF0000000000000000000000","waiterEnded":"2026-12-01T10:02:00.000Z","harness":${JSON.stringify(HARNESS)},"ended":"2026-12-01T10:02:00.000Z","turn":"out"}`,
  wakeRecord: `{"last":"2026-12-01T10:03:00.000Z","runs":{"the-session":{"${POST_ID}":{"state":"handed","since":"2026-12-01T10:03:00.000Z"}}},"holders":{"the-session":${JSON.stringify(HARNESS)}},"newest":{"the-host\\u00004242\\u0000Tue Dec  1 09:59:00 2026":"the-session"}}`,
};

const fieldsOf = (text) => JSON.parse(text);

test("a member's record, armed and in a turn or ended, holds the fields the board's form says, and is read back from the text of that form", () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(0), waiter, until: at(30), harness });
  const armedInTurn = applyLayer(armed, { kind: 'turn-started', session, at: at(1), turnLease, harness });
  const ended = applyBaseline(applyBaseline(armed, { kind: 'waiter-ended', session, at: at(2), waiter }), { kind: 'harness-ended', session, at: at(2), harness, waiter });
  const written = { form: BOARD_FORM, armedInTurn: fieldsOf(serialiseMemberRecord(armedInTurn)), ended: fieldsOf(serialiseMemberRecord(ended)) };
  assert.deepEqual(written, { form: HELD.form, armedInTurn: fieldsOf(HELD.armedInTurn), ended: fieldsOf(HELD.ended) }, CHANGE_THE_FORM);
  assert.deepEqual([parseMemberRecord(HELD.armedInTurn), parseMemberRecord(HELD.ended)], [armedInTurn, ended], CHANGE_THE_FORM);
});

test("a member's wake record, with a run its harness process holds, holds the fields the board's form says, and is read back from the text of that form", () => {
  const started = withRunStarted(EMPTY_WAKE_RECORD, { session, holder: HARNESS, keptForItsHolder: true, newestOfItsProcess: true }, new Set());
  const record = withWake(started, { session, ids: [POST_ID], at: at(3), holder: HARNESS }, new Set());
  assert.deepEqual({ form: BOARD_FORM, wakeRecord: fieldsOf(serialiseWakeRecord(record)) }, { form: HELD.form, wakeRecord: fieldsOf(HELD.wakeRecord) }, CHANGE_THE_FORM);
  assert.deepEqual(parseWakeRecord(HELD.wakeRecord), record, CHANGE_THE_FORM);
});
