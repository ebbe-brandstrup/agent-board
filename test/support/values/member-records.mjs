import { BoardId } from '../../../src/ids.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { msOfTime } from '../../../src/time-forms.mjs';

/*
 * Values the cases of a member's record share: its session and a newer one, its waiters, the
 * harness process it names, the turn lease, times by the minute, and records written by hand.
 */

export const [session, newer] = [SessionId.parse('the-session'), SessionId.parse('a-newer-session')];
export const [waiter, newerWaiter, secondToLand] = [BoardId.parse('01JF0000000000000000000000'), BoardId.parse('01JF0000000000000000000001'), BoardId.parse('01JF0000000000000000000002')];
export const harness = Object.freeze({ host: 'the-host', pid: 4242, startedAt: 'Tue Dec  1 09:59:00 2026' });
export const otherHarness = Object.freeze({ host: 'the-host', pid: 4242, startedAt: 'Tue Dec  1 10:30:00 2026' });
export const turnLease = 600_000;
export const refusedAsBadRecord = (error) => error instanceof BoardRefusal && error.code === 'bad-record';

/** The time `minutes` after ten o'clock on the first of December, as text and as milliseconds. */
export const text = (minutes) => `2026-12-01T10:${String(minutes).padStart(2, '0')}:00.000Z`;
export const at = (minutes) => msOfTime(text(minutes));

/** A record written by hand: the session's, out of a turn, with `fields` over it. */
export const record = (fields = {}) => Object.freeze({ session: session.toString(), turn: 'out', ...fields });
export const attached = (fields = {}) => record({ waiter: waiter.toString(), until: text(30), waiterSince: text(0), harness, ...fields });

export const alive = (minutes) => ({ now: at(minutes), harnessLives: 'alive' });
