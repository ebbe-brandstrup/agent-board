import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { handOverCommand, HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { starterDescriptor } from '../src/receiver/detached.mjs';
import { endedUnheard, starterHears, unheardNotice } from '../src/receiver/unheard.mjs';
import { SessionId } from '../src/session-id.mjs';

const session = SessionId.parse('codex-thread');
const refused = new BoardRefusal('no-board', 'the board went away');

test("a receiver that ends by an error nobody hears tells its session why, through its row's hand-over command", () => {
  assert.deepEqual(unheardNotice(HARNESS_ROWS.codex, { session, error: refused, heard: false }), handOverCommand(HARNESS_ROWS.codex, { session, text: endedUnheard(refused) }));
});

test('a receiver that ends by an error whoever started it hears tells its session nothing', () => {
  assert.equal(unheardNotice(HARNESS_ROWS.codex, { session, error: refused, heard: true }), undefined);
});

test("the notice names a refusal by its code and why, and any other error by its message, and says the member's messages wait on the board", () => {
  assert.match(endedUnheard(refused), /no-board: the board went away/);
  assert.match(endedUnheard(new TypeError('a fault')), /failing with a fault\./);
  assert.match(endedUnheard(refused), /wait unread on the board/);
});

test('a receiver started apart is heard by its starter only while it has not served and the starter still reads it', () => {
  assert.equal(starterHears({ startedApart: true, served: false, reading: true }), true);
  assert.equal(starterHears({ startedApart: true, served: false, reading: false }), false, 'the starter has ended');
  assert.equal(starterHears({ startedApart: true, served: true, reading: true }), false, 'the starter lets go once the receiver serves, whatever its pipe still takes');
});

test('a receiver not started apart is heard by whoever started it, served or not, as any command is', () => {
  for (const served of [false, true]) assert.equal(starterHears({ startedApart: false, served, reading: false }), true, String(served));
});

test("a receiver speaks to a starter only on the descriptor its environment names as the one its starter gave it", () => {
  assert.equal(starterDescriptor({ BOARD_RECEIVER_STARTER_FD: '3' }), 3);
  assert.equal(starterDescriptor({}), undefined, 'a receiver run by hand writes no descriptor it was not given');
  assert.equal(starterDescriptor({ BOARD_RECEIVER_STARTER_FD: '7' }), undefined, 'a descriptor no starter gives');
});
