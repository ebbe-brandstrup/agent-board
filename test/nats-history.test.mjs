import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { readRecords } from '../src/nats/history.mjs';
import { permissionsFor } from '../src/nats/permissions.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { Position } from '../src/position.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { dateAt, msOfTime } from '../src/time-forms.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { RECORDER } from './support/values/members.mjs';

const recorder = MemberId.parse(RECORDER);
const filter = SUBJECTS.postsTo(recorder);
const BOARD_MADE = dateAt(msOfTime('2026-12-08T10:00:00.000Z'));
const STORED = dateAt(msOfTime('2026-12-08T10:05:00.000Z'));
/** The position of a recorder given the message at place 7 of the posts to it. */
const after = Position.parse(undefined, BOARD_MADE.toISOString()).movedTo(new Map([[filter, 7]]), { [filter]: STORED.toISOString() }).toString();

/** A recorder's client whose listings of the posts to it give each of `answers` in turn, and then the last again, and of anything else nothing. */
function listingInTurn(answers) {
  return {
    member: recorder,
    permissions: permissionsFor(grantsFrom({ members: { [recorder]: {} } }), recorder),
    clock: boundedClock(),
    get: async () => ({ time: BOARD_MADE }),
    list: async (_stream, on) => (on !== filter ? [] : answers.length > 1 ? answers.shift() : answers[0]),
  };
}

test('a record a server of the board does not hold yet, which another gave, is waited for, and the position is taken once it does', async () => {
  const { records, position } = await readRecords(listingInTurn([[], [], [{ seq: 7, time: STORED }]]), after);
  assert.deepEqual([records, position], [[], after]);
});

const REFUSED = { 'none from that place on': [], 'another at that place': [{ seq: 7, time: BOARD_MADE }], 'the next only past that place': [{ seq: 8, time: STORED }] };
for (const [held, listed] of Object.entries(REFUSED)) {
  test(`a position whose last record the board does not hold is refused bad-position, saying the board is an older copy: ${held}`, async () => {
    await assert.rejects(readRecords(listingInTurn([listed]), after), (error) => error instanceof BoardRefusal && error.code === 'bad-position' && /older copy/.test(error.message));
  });
}
