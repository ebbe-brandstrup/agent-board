import { MemberId } from '../member-id.mjs';

/**
 * The answer of a door a harness runs in a session that is no member's: it opened no board, and
 * recorded, read and armed nothing.
 */
export const NOT_ON_THE_BOARD = Object.freeze({
  onBoard: false,
  means: 'Neither --as nor BOARD_MEMBER names a member, so this session is not on the board: nothing was recorded, read or armed. Start the session with BOARD_MEMBER naming its member to put it on the board.',
});

/** How a door a harness runs learns its member, as the first sentence of its help. */
export const SESSION_MEMBER_HELP = 'The member is <id>, or BOARD_MEMBER where --as is not given; in a session neither names a member of, it opens no board and prints { onBoard: false, means }.';

/**
 * The member a harness's session is, as one of its doors learns it: `--as` where the door was given
 * it, and otherwise the session's `BOARD_MEMBER`, which a door loaded for every session of its
 * harness reads, so that a session started without it is not on the board.
 *
 * @param {{ as?: MemberId, env: Record<string, string | undefined> }} given `--as`, as a member id,
 *   and the session's environment
 * @returns {MemberId | undefined} undefined where neither names a member, `BOARD_MEMBER` set empty
 *   included
 * @throws {import('../refusal.mjs').BoardRefusal} `bad-member` for a `BOARD_MEMBER` that is no member id
 */
export function sessionMember({ as, env }) {
  if (as !== undefined) return as;
  return env.BOARD_MEMBER ? MemberId.parse(env.BOARD_MEMBER) : undefined;
}
