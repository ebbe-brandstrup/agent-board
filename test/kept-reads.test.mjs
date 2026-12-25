import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MemberId } from '../src/member-id.mjs';
import { boardName, isStale, keptReadsFolders, settles } from '../src/receiver/kept-reads.mjs';

const [critic, builder] = [MemberId.parse('run/critic'), MemberId.parse('run/builder')];

test('an answer about the message settles its read, and one about the board, the credential or the connection keeps it, whatever its code', () => {
  const settling = [{ id: 'a', answered: 'read' }, { id: 'a', answered: 'queued' }, { id: 'a', refused: 'unknown-message', ofTheMessage: true }, { id: 'a', refused: 'not-granted', ofTheMessage: true }];
  const keeping = [{ id: 'a', refused: 'no-board', ofTheMessage: false }, { id: 'a', refused: 'not-granted', ofTheMessage: false }, { id: 'a', refused: 'a-code-nobody-listed', ofTheMessage: false }, { id: 'a', failed: 'the connection closed' }, { id: 'a', unanswered: 'the board did not answer by the deadline', gaveUp: true }];
  assert.deepEqual([settling.map(settles), keeping.map(settles)], [settling.map(() => true), keeping.map(() => false)]);
});

test('a read kept for the whole of the time its board keeps reads is stale, and one kept a moment less is not, a year as well as a minute', () => {
  const A_YEAR = 365 * 24 * 60 * 60_000;
  assert.deepEqual([isStale(0, A_YEAR - 1, A_YEAR), isStale(0, A_YEAR, A_YEAR)], [false, true]);
  assert.deepEqual([isStale(0, 59_999, 60_000), isStale(0, 60_000, 60_000)], [false, true]);
});

test('the reads of two boards on one machine, or two members of one board, are kept apart, and those of one board under one folder', () => {
  const [local, nats] = [boardName({ adapter: 'local', folder: '/srv/board' }), boardName({ adapter: 'nats', issuer: 'AISSUER', server: 'tls://x' })];
  const placeOf = (board, member) => keptReadsFolders({ stateFolder: '/state', board, member });
  const [one, other, otherBoard] = [placeOf(local, critic), placeOf(local, builder), placeOf(nats, critic)];
  assert.notEqual(one.member, other.member);
  assert.equal(one.board, other.board);
  assert.notEqual(one.board, otherBoard.board);
  assert.ok(one.member.startsWith(`${one.board}/`) && one.board.startsWith('/state/'));
  assert.notEqual(boardName({ adapter: 'local', folder: '/srv/board' }), boardName({ adapter: 'local', folder: '/srv/other' }));
});
