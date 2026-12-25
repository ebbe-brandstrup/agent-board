import { postMessage } from './adapter.mjs';
import { BoardId } from './ids.mjs';
import { BoardRefusal } from './refusal.mjs';
import { idsNeeded, messagesToRead, threadsToRead, turnsToFile, withEndedTurn } from './turn-end.mjs';
import { withoutPosts } from './turn-record.mjs';

/** The longest, in milliseconds, a turn's end is waited for once its harness ran its hooks for it, which other hooks may still hold open or refuse. */
export const TURN_END_WAIT_MS = 10 * 60_000;
/** How often, in milliseconds, the harness's record is looked at for the end. */
export const TURN_END_LOOK_MS = 100;

/**
 * What to do about a turn whose harness has run its hooks for its end.
 *
 * @param {import('./turn-end.mjs').HarnessTurn[]} turns the session's turns as its harness's record gives them now
 * @param {{ current: string, harnessGone: boolean, waited: number }} seen the turn the hooks ran for, whether the harness's process
 *   has ended, and for how many milliseconds its end was waited for
 * @returns {{ file: import('./turn-end.mjs').HarnessTurn[] } | { wait: true } | { leave: true }} `file` once the turn has ended, with the
 *   turns to file: a turn still going on when its harness has gone ends cut off, as nothing can end it any more. `leave` where
 *   it has not ended in time, which leaves it to the session's next event
 */
export function endOfTurn(turns, { current, harnessGone, waited }) {
  const turn = turns.find(({ id }) => id === current);
  if (turn?.ended !== undefined) return { file: turns };
  if (harnessGone) return { file: turns.map((each) => (each.ended === undefined ? { ...each, ended: 'cut' } : each)) };
  return waited < TURN_END_WAIT_MS ? { wait: true } : { leave: true };
}

/** What a refusal of a post says when the board may still take it later, such as one it could not be reached for. */
const PASSING = new Set(['no-board', 'board-failed', 'outbox-full', 'unconfirmed']);

/**
 * @param {unknown} error what posting threw
 * @returns {string | undefined} the board's reason where it will never take the post; undefined where it may take it later
 */
export function refusedForGood(error) {
  return error instanceof BoardRefusal && !PASSING.has(error.code) ? `${error.code}: ${error.message}` : undefined;
}

/**
 * The one member whose messages `member` may record: the owner who types to its session.
 *
 * @param {import('./member-list.mjs').ListedMember[]} listed whom `member` may address, as the port's `members` gives it
 * @returns {import('./member-id.mjs').MemberId | undefined} undefined where there is none, or more than one, as nothing then says who typed
 */
export function ownerAmong(listed) {
  const recorded = listed.filter((each) => each.recorded === true);
  return recorded.length === 1 ? recorded[0].id : undefined;
}

/**
 * The change of a turn record that files every turn to file (`turnsToFile`), for the port's `changeTurn`.
 *
 * @param {object} given
 * @param {import('./adapter.mjs').BoardPort} given.port
 * @param {import('./member-id.mjs').MemberId} given.member
 * @param {import('./member-id.mjs').MemberId} given.owner
 * @param {import('./turn-end.mjs').HarnessTurn[]} given.turns the session's turns
 * @param {string} given.current the turn the event is of
 * @param {import('./system-clock.mjs').Clock} given.clock
 * @returns {(record: import('./turn-record.mjs').TurnRecord) => Promise<import('./turn-record.mjs').TurnRecord>}
 */
export function filingTurns({ port, member, owner, turns, current, clock }) {
  return async (record) => {
    let filed = record;
    for (const turn of turnsToFile(record, turns, current)) {
      const ids = Array.from({ length: idsNeeded(filed, turn) }, () => BoardId.fresh(clock).toString());
      const messages = await valuesOf(messagesToRead(turn, owner).map(String), (id) => messageOnTheBoard(port, member, id));
      const latest = await valuesOf(threadsToRead(filed), (thread) => latestFrom(port, member, owner, thread));
      filed = withEndedTurn(filed, turn, { owner, ids, messages, latest });
    }
    return filed;
  };
}

/**
 * Makes the posts the member's turn record still holds, in their order, and takes each out once the board has it, or will
 * never take it. It stops at one the board may take later, since those after it may be in the thread that one begins.
 *
 * @param {{ port: import('./adapter.mjs').BoardPort, member: import('./member-id.mjs').MemberId, owner: import('./member-id.mjs').MemberId, record: import('./turn-record.mjs').TurnRecord }} given
 * @returns {Promise<void>}
 */
export async function makePosts({ port, member, owner, record }) {
  const settled = await settledInOrder(record.posts, (post) => postMessage(port, postRequestOf(post, { member, owner })));
  if (settled.length > 0) await port.changeTurn(member, (now) => withoutPosts(now, settled));
}

/**
 * Makes `posts` one after another, up to the first the board may take later.
 *
 * @param {readonly import('./filing.mjs').Filed[]} posts
 * @param {(post: import('./filing.mjs').Filed) => Promise<unknown>} make throws what the board refused
 * @returns {Promise<{ id: string, refused?: string }[]>} those the board has or will never take, as `withoutPosts` takes them
 */
export async function settledInOrder(posts, make) {
  const settled = [];
  for (const post of posts) {
    try {
      await make(post);
      settled.push({ id: post.id });
    } catch (error) {
      const refused = refusedForGood(error);
      if (refused === undefined) return settled;
      settled.push({ id: post.id, refused });
    }
  }
  return settled;
}

/**
 * A post a turn record holds as the board is asked for it: the owner's own words are recorded by the member they were typed to.
 *
 * @param {import('./filing.mjs').Filed} post
 * @param {{ member: import('./member-id.mjs').MemberId, owner: import('./member-id.mjs').MemberId }} between
 * @returns {object} what `postMessage` takes
 */
export function postRequestOf({ id, from, thread, replyTo, text, filedBy, fields }, { member, owner }) {
  return {
    ...(from === 'owner' ? { from: owner, to: member, recordedBy: member } : { from: member, to: owner }),
    id: BoardId.parse(id), text, filedBy,
    ...(thread === id ? {} : { thread: BoardId.parse(thread) }),
    ...(replyTo === undefined ? {} : { replyTo: BoardId.parse(replyTo) }),
    ...(fields === undefined ? {} : { fields }),
  };
}

async function messageOnTheBoard(port, member, id) {
  const [post, facts] = await Promise.all([orNothing(port.show(member, BoardId.parse(id))), orNothing(port.facts(member, BoardId.parse(id)))]);
  return { text: post?.text ?? '', answered: facts?.answered !== undefined };
}

async function latestFrom(port, member, owner, thread) {
  const posts = await orNothing(port.thread(member, BoardId.parse(thread)));
  return posts?.findLast(({ from }) => from !== undefined && from.equals(owner))?.id.toString();
}

/** What the board gave, or undefined where it refused for good, as for a thread whose first post still waits. */
async function orNothing(asked) {
  try {
    return await asked;
  } catch (error) {
    if (refusedForGood(error) === undefined) throw error;
    return undefined;
  }
}

async function valuesOf(names, valueOf) {
  const entries = await Promise.all(names.map(async (name) => [name, await valueOf(name)]));
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}
