import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runSingleCommand } from '../src/command.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { READ, RECEIVE, STATE } from '../src/receiver/commands.mjs';
import { NOT_ON_THE_BOARD, sessionMember } from '../src/receiver/session-member.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

const critic = MemberId.parse('run/critic');

test('a session is the member --as names, whatever BOARD_MEMBER says', () => {
  assert.deepEqual(sessionMember({ as: critic, env: { BOARD_MEMBER: 'run/builder' } }), critic);
  assert.deepEqual(sessionMember({ as: critic, env: {} }), critic);
});

test('without --as, a session is the member BOARD_MEMBER names', () => {
  assert.equal(sessionMember({ env: { BOARD_MEMBER: 'run/critic' } }).toString(), 'run/critic');
});

test('a session that neither --as nor BOARD_MEMBER names a member of, BOARD_MEMBER set empty included, is no member', () => {
  for (const env of [{}, { BOARD_MEMBER: '' }]) assert.equal(sessionMember({ env }), undefined, JSON.stringify(env));
});

test('a BOARD_MEMBER that is no member id is refused, as --as would be', () => {
  assert.throws(() => sessionMember({ env: { BOARD_MEMBER: 'not a member' } }), (error) => error instanceof BoardRefusal && error.code === 'bad-member');
});

/** What a door command reaches, where opening the board fails the case: a door with no member must not reach it. */
const ioWithNoBoard = (input) => ({
  env: {},
  board: async () => assert.fail('the board was opened'),
  port: async () => assert.fail('the board was opened'),
  readStdin: async () => input,
  receiverEffects: () => assert.fail('the receiver started'),
});

test('A27 without BOARD_MEMBER or --as, each door a harness runs opens no board and answers, exit 0, that the session is not on the board', async () => {
  const doors = [
    ['board-receive', RECEIVE, ['--harness', 'claude'], harnessEvent('claude', 'SessionStart')],
    ['board-state', STATE, ['--harness', 'claude'], harnessEvent('claude', 'PreToolUse')],
    ['board-read', READ, ['--harness', 'codex'], harnessEvent('codex', 'UserPromptSubmit')],
  ];
  for (const [name, door, args, input] of doors) {
    const { exitCode, value } = await runSingleCommand(name, door, args, ioWithNoBoard(input), { forHarness: true });
    assert.deepEqual({ exitCode, value }, { exitCode: 0, value: NOT_ON_THE_BOARD }, name);
  }
  assert.equal(NOT_ON_THE_BOARD.onBoard, false);
  assert.match(NOT_ON_THE_BOARD.means, /BOARD_MEMBER/);
});
