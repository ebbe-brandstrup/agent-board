import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { NOT_ASKED } from '../src/receiver/read-step.mjs';
import { stepTells } from '../src/receiver/step-told.mjs';

const KEPT_AGAIN = 'it is kept on this machine and asked for again by itself';
const END_MEANS = "others see you working until your turn's claim lapses, unless a later event of yours is recorded first";
const refusal = { code: 'no-board', message: 'the server at nats://board did not answer' };

test('why a read was not written is told in one sentence whatever its cause and however many reads it concerns: a refusal names what to put right, and a kept read is asked for again', () => {
  assert.equal(stepTells({ readFailed: `no-board: ${refusal.message}`, kept: ['a', 'b'], refusal }), `the board refused a read of yours, no-board: ${refusal.message}; put that right, and the read, kept on this machine, is asked for again by itself`);
  assert.equal(stepTells({ readFailed: 'closed', kept: ['a', 'b'] }), `a read of yours is not written yet, as closed; ${KEPT_AGAIN}`);
  assert.equal(stepTells({ readFailed: 'the reads kept on this machine could not be read: EACCES', kept: [] }), 'a read of yours was not written: the reads kept on this machine could not be read: EACCES');
});

test('a read shown that could not be kept is told as lost, though an older read is kept, and with the refusal that left it unwritten', () => {
  const lost = { readFailed: 'the reads shown could not be kept', keepFailed: 'ENOSPC', kept: ['older'] };
  assert.equal(stepTells(lost), 'a read of yours was not written and could not be kept on this machine, so it is not asked for again: ENOSPC');
  assert.equal(stepTells({ ...lost, refusal }), `a read of yours was not written, as the board refused it, no-board: ${refusal.message}, and could not be kept on this machine, so it is not asked for again: ENOSPC`);
});

test('a step whose every read was written or queued, and whose turn was recorded, tells its user nothing', () => {
  assert.equal(stepTells({ kept: [] }, 'turn-started'), undefined);
});

test("a turn event not recorded is told by what it was and what that leaves the member's state as", () => {
  assert.equal(stepTells({ turnFailed: 'disk on fire' }, 'turn-started'), "the start of your turn was not recorded, as disk on fire; the turn's next event that the board records starts it");
  assert.equal(stepTells({ turnFailed: 'disk on fire' }, 'turn-ended'), `the end of your turn was not recorded, as disk on fire; ${END_MEANS}`);
  assert.equal(stepTells({ turnFailed: 'disk on fire' }, 'harness-ended'), 'the end of your session was not recorded, as disk on fire; others see you offline once the board finds its process gone, and deaf where it cannot look');
});

test("an event within a turn that was not recorded tells nothing, as the turn's next event records it, while a read beside it is still told", () => {
  assert.equal(stepTells({ turnFailed: 'the board did not answer by the deadline' }, 'in-turn'), undefined);
  assert.equal(stepTells({ readFailed: 'closed', kept: ['a'], turnFailed: 'closed' }, 'in-turn'), `a read of yours is not written yet, as closed; ${KEPT_AGAIN}`);
});

test('a read and a turn event left undone are told in one sentence, the read first, and a cause they share is said once', () => {
  const givenUp = 'the board did not answer by the deadline';
  assert.equal(stepTells({ readFailed: givenUp, kept: ['a'], turnFailed: givenUp }, 'turn-ended'), `a read of yours is not written yet, as ${givenUp}; ${KEPT_AGAIN}; for the same reason, the end of your turn was not recorded; ${END_MEANS}`);
  assert.equal(stepTells({ readFailed: `no-board: ${refusal.message}`, kept: ['a'], refusal, turnFailed: refusal.message }, 'turn-started'), `the board refused a read of yours, no-board: ${refusal.message}; put that right, and the read, kept on this machine, is asked for again by itself; for the same reason, the start of your turn was not recorded; the turn's next event that the board records starts it`);
  assert.equal(stepTells({ readFailed: NOT_ASKED, kept: ['a'], turnFailed: givenUp }, 'turn-started'), `a read of yours is not written yet, as ${NOT_ASKED}; ${KEPT_AGAIN}; for the same reason, the start of your turn was not recorded; the turn's next event that the board records starts it`);
  assert.equal(stepTells({ readFailed: 'closed', kept: ['a'], turnFailed: 'disk on fire' }, 'turn-started'), `a read of yours is not written yet, as closed; ${KEPT_AGAIN}; and the start of your turn was not recorded, as disk on fire; the turn's next event that the board records starts it`);
});
