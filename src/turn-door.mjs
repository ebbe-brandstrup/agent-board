import { postMessage } from './adapter.mjs';
import { BoardId } from './ids.mjs';
import { BoardRefusal, isOfOneMessage, isRecorded } from './refusal.mjs';
import { idsNeeded, messagesToRead, threadsToRead, turnsToFile, withEndedTurn } from './turn-end.mjs';
import { withPostAnswered } from './turn-record.mjs';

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

/** What a refusal says where the board may answer otherwise later, such as one it could not be reached for. */
const PASSING = new Set(['no-board', 'board-failed', 'outbox-full', 'unconfirmed']);

/**
 * @param {unknown} error what opening or reading the board threw
 * @returns {string | undefined} the board's reason where asking again gives the same; undefined where it may not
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
 * @param {readonly string[]} given.begun as `turnsToFile` takes it
 * @param {import('./system-clock.mjs').Clock} given.clock
 * @returns {(record: import('./turn-record.mjs').TurnRecord) => Promise<import('./turn-record.mjs').TurnRecord>}
 */
export function filingTurns({ port, member, owner, turns, current, begun, clock }) {
  return async (record) => {
    let filed = record;
    for (const turn of turnsToFile(record, turns, { current, begun })) {
      const ids = freshIds(idsNeeded(filed, turn), clock);
      const messages = await valuesOf(messagesToRead(turn, owner).map(String), (id) => messageOnTheBoard(port, member, id));
      const latest = await valuesOf(threadsToRead(filed), (thread) => latestFrom(port, member, owner, thread));
      filed = withEndedTurn(filed, turn, { owner, ids, messages, latest });
    }
    return filed;
  };
}

/**
 * Makes the posts the member's turn record holds, in their order, each settled by what the board answered about it (`answerAboutPost`).
 *
 * It stops at one the board could not be asked about, or failed on twice, since those after it may be in the thread that
 * one begins. One that waits on the board for a forwarder stays in the record, to be asked about again: the board may yet
 * refuse it, and asking again under its id makes no second post.
 *
 * @param {{ port: import('./adapter.mjs').BoardPort, member: import('./member-id.mjs').MemberId, owner: import('./member-id.mjs').MemberId, record: import('./turn-record.mjs').TurnRecord, clock: import('./system-clock.mjs').Clock }} given
 * @returns {Promise<boolean>} whether the board was asked about them all
 */
export async function makePosts({ port, member, owner, record, clock }) {
  const asked = new Set();
  const underNewIds = new Set();
  let held = record;
  for (;;) {
    const post = held.posts.find(({ id }) => !asked.has(id));
    if (post === undefined) return true;
    asked.add(post.id);
    const answer = await answerAboutPost(() => postMessage(port, postRequestOf(post, { member, owner })));
    if (answer.later) return false;
    if (answer.waits) continue;
    const failedAgain = answer.failed !== undefined && underNewIds.has(post.id);
    held = await port.changeTurn(member, (now) => {
      const ids = freshIds(now.posts.length, clock);
      ids.forEach((id) => underNewIds.add(id));
      return withPostAnswered(now, post.id, { ...answer, tell: failedAgain }, ids);
    });
    if (failedAgain) return false;
  }
}

/** The refusals of a post itself, made before the board is asked for it. */
const NEVER_ASKED = new Set(['too-large']);

/**
 * What the board's answer to a post means for it.
 *
 * @param {() => Promise<{ queued?: string }>} make asks for the post, and throws what refused it
 * @returns {Promise<{ taken: true } | { waits: true } | { refused: string } | { failed: string } | { later: true }>} `refused` and `failed` only for
 *   an answer that stands for the post's id whenever it is asked for (`isRecorded`): the board refused it, or failed in deciding it.
 *   `later` where the board gave no answer about it, whatever kept it from being asked
 */
export async function answerAboutPost(make) {
  try {
    const { queued, pending } = await make();
    return queued === undefined && pending === undefined ? { taken: true } : { waits: true };
  } catch (error) {
    if (!isRecorded(error) && !isOfOneMessage(error) && !NEVER_ASKED.has(error.code)) return { later: true };
    return error.code === 'board-failed' ? { failed: error.message } : { refused: `${error.code}: ${error.message}` };
  }
}

const freshIds = (length, clock) => Array.from({ length }, () => BoardId.fresh(clock).toString());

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
  const message = BoardId.parse(id);
  const post = await orNothing(port.show(member, message));
  if (post?.to?.equals(member) !== true) return undefined;
  return { text: post.text, answered: await isAnsweredBy(member, message, port) };
}

/** Whether the member itself replied to a message to it. The message's `answered` fact does not say, as it is the first reply's, whoever sent that. */
async function isAnsweredBy(member, message, port) {
  const sentSince = await orNothing(port.posts(member, member, { after: message }));
  return sentSince?.some(({ replyTo }) => replyTo?.equals(message) === true) === true;
}

async function latestFrom(port, member, owner, thread) {
  const posts = await orNothing(port.thread(member, BoardId.parse(thread)));
  return posts?.findLast(({ from, to }) => from?.equals(owner) === true && to?.equals(member) === true)?.id.toString();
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
