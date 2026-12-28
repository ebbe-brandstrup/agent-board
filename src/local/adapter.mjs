import { asPort } from '../adapter.mjs';
import { requireSessionId } from '../session-id.mjs';
import { boardFolder } from './board-folder.mjs';
import { ownFoldersOf } from './board-folders.mjs';
import { afterOpening, byTheDeadline, forwarderAskedForEachSlice } from './board-waits.mjs';
import { localMemberRecords } from './member-records.mjs';
import { memberRecordOperations } from '../member-records.mjs';
import { successorOf } from '../grants.mjs';
import { withStates } from '../member-list.mjs';
import { readGrants } from './grants-folder.mjs';
import { membersShownTo } from './members-shown.mjs';
import { harnessLives as harnessLivesHere } from '../harness-process.mjs';
import { forwarderStarter } from './forwarder-starter.mjs';
import { heldElsewhereFrom, lastWakeOf, newestUnder, withHandOverReleased, withRunStarted, withWake } from '../wake-record.mjs';
import { TURN_RECORDS } from './turn-records.mjs';
import { changeWakeRecord, readWakeRecord } from './wake-records.mjs';
import { grantedToPost, readRecords } from './history.mjs';
import { inbox } from './inbox.mjs';
import { take } from './listening.mjs';
import { markRead, post, recordInTheLog } from './member-requests.mjs';
import { tidyOutbox } from './outbox-requests.mjs';
import { facts, posts, show } from './shown-messages.mjs';
import { threadGiven, threads } from './threads.mjs';
import { nextUnread, unreadCount } from './unread.mjs';

/**
 * The local board's port. Every answer is read from the views the forwarder publishes from the
 * board's record (`view-reads.mjs`), never from the record, which only the forwarder opens; a
 * message counts once the publication mark covers it, so whatever one member is shown every member's
 * views show. A member's post and read go to its outbox as requests, and resolve once the views show
 * their outcome: the post's delivered fact or the read, or the refusal of this attempt; a read also
 * resolves, as queued, where the board has no forwarder to record it.
 * Listening hands over the posts to the member in the order the record holds them, passing over
 * those whose acknowledgement the views show or the member's outbox has asked for, and
 * acknowledging asks for it in the member's outbox, without waiting for the forwarder. Each command run
 * as a member, `post`, `take`, `markRead`, `heartbeat`, `posts` and `inbox`, first removes the requests in
 * that member's outbox whose outcome the views show.
 *
 * Every operation that makes, writes or removes anything in a member's folders, or reads its wake
 * record or turn record, `post`, `take`, `markRead`, `heartbeat`, `recordBaseline`, `recordLayer`, `posts`, `inbox`,
 * `startRun`, `newestConversation`, `commitWake`, `releaseHandOver`, `nextUnread`, `unreadCount`, `lastWake`, `turn` and `changeTurn`, first asks the board's rule for them (`ownFoldersOf`)
 * and refuses `not-granted` or `bad-grants`, before anything in them is touched, for a user the rule
 * does not allow. What gives a member messages, `take`, `nextUnread`, `unreadCount`, `posts` and `inbox`,
 * also refuses `not-granted` for a member the grants do not define, as the forwarder refuses its every
 * request, so a member dropped from the grants is handed nothing it could not read.
 *
 * The unread posts to a member are those its head lists unread, less, for each session, the ones
 * the member's wake record says were handed to its current run. The wake record is committed whole,
 * a version at a time (`own-records.mjs`); each change drops the messages the views show no longer unread.
 *
 * A member's record is kept as `local/member-records.mjs` says, and read and written through the
 * operations `member-records.mjs` gives every board, with its harness process checked through
 * `harnessLives`.
 *
 * Before anything in the board folder is read or written, at the first operation, the folder is
 * opened in this build's form (`boardFolderInThisForm`): a new one is named this build's form, and
 * every operation is refused, `bad-record` or `no-board`, for one that refuses so.
 *
 * The board asks its starter (`forwarderStarter`) for a forwarder as a command opens it, at its
 * first operation, which waits for the answer, and again once each slice of the forwarder lease in
 * every wait that needs one: a post's or a read's for the forwarder's decision, which lasts only
 * while the board has a forwarder, and a `take`'s or a `nextUnread`'s for a message, as a listen or
 * a receiver waits, the last two no later than their timeout. Every wait, the opening's included, ends by
 * the command's deadline where it gives one, and `close` waits for a launch of a forwarder still under way, so
 * a command leaves one launched however short its limit. So a wait ends unanswered only where no
 * forwarder could be had, and a long wait has a forwarder started for it whenever none runs. Where
 * the board's last forwarder failed lately (`ForwarderFailed`), a post or a read is answered queued
 * with why, the opening refuses nothing, and a `take` or a `nextUnread` goes on waiting, as it reads
 * the views, which the failure leaves as they were.
 *
 * @param {string} root the board folder
 * @param {import('../timing.mjs').Timing} timing the clock the port reads, the length of the
 *   staleness of a temporary file, and the command's deadline: every wait the board makes for the
 *   command, for a forwarder, a decision or a message, ends by then (`untilSettledOrDeadline`)
 * @param {{ running: string, env: Record<string, string | undefined>, harnessLives?: (recorded: object | undefined) => Promise<'alive' | 'gone' | 'unknown'> }} context
 *   the file of the command that is running, whose folder holds the `board` entry a forwarder is
 *   started from; the environment the forwarder is started with; and how a recorded harness
 *   process is checked, on this host by default
 * @returns {{ port: import('../adapter.mjs').BoardPort, close: () => Promise<void> }} `close`, which resolves once
 *   no launch of a forwarder is under way (`launched`), and the port, whose `post` and `markRead` write their request and wait for
 *   the forwarder's decision for as long as the board has a forwarder (`submission.mjs`): `post`
 *   resolves `{ id, thread }` once the record holds it, or `{ id, queued: 'no-forwarder' }` where no
 *   forwarder could be had, leaving the request for the next to decide, and refuses
 *   `id-reused` for an id the record holds for a different post; `markRead` resolves `{ recorded: true }`,
 *   or `{ recorded: false, queued }` with the same reasons. A command that reads, `take`, `facts`,
 *   `show`, `posts`, `inbox`, `records`, `nextUnread` and `unreadCount`, answers at once from the last views,
 *   whatever holds the record, and a board nothing has been published for answers as one that holds
 *   nothing; such a read refuses `bad-record` for a view the forwarder did not publish, but `unreadCount`,
 *   which answers `undefined`. A post, a
 *   read and a listen or a receiver's wait meeting such a view still write their request or wait,
 *   as the forwarder decides from the record and publishes the view again. A
 *   post, a read or an acknowledgement is refused `outbox-full`, writing nothing, where the member's
 *   outbox holds `MAX_OUTBOX_ENTRIES` entries or more.
 */
export function openLocalBoard(root, timing, { running, env, harnessLives = harnessLivesHere }) {
  const folder = boardFolder(root);
  const starter = byTheDeadline(forwarderStarter(root, { timing, running, env }), timing);
  const timingAndStarter = { timing, starter };
  const waiting = { ...timing, askForForwarder: forwarderAskedForEachSlice(starter, timing) };
  const members = memberRecordOperations(localMemberRecords(folder, timing), { clock: timing.clock, harnessLives, leases: timing.leases });
  const { operations, launched } = afterOpening(root, starter, timing.clock.now, {
    post: (message) => post(folder, message, timingAndStarter),
    take: (member, { timeout } = {}) => take(folder, member, timeout, waiting),
    markRead: (id, reader) => markRead(folder, id, reader, timingAndStarter),
    recordInTheLog: (member, asked) => recordInTheLog(folder, member, asked, timingAndStarter),
    heartbeat: async (member, ttl) => {
      await tidyOutbox(folder, await ownFoldersOf(folder, member), timing);
      return members.heartbeat(member, ttl);
    },
    recordBaseline: members.recordBaseline,
    recordLayer: members.recordLayer,
    memberState: members.memberState,
    successorOf: async (member) => successorOf(await readGrants(folder.grants), member),
    members: async (reader) => {
      const { listed, lookUps } = await membersShownTo(folder, reader, members.memberState);
      return withStates(listed, lookUps);
    },
    facts: (reader, id) => facts(folder, reader, id),
    present: members.present,
    ownPresence: members.ownPresence,
    posts: (reader, from, asked) => posts(folder, reader, from, asked, timing),
    inbox: (reader, whose, asked) => inbox(folder, reader, whose, asked, timing),
    nextUnread: (member, { session, holder, timeout, except = [] } = {}) => nextUnread(folder, member, { session: requireSessionId(session), holder, heldElsewhereFrom: heldElsewhereFrom(timing) }, timeout, new Set(except.map(String)), waiting),
    startRun: async (member, session, { holder, keptForItsHolder, newestOfItsProcess } = {}) => {
      await changeWakeRecord(folder, member, (record, read) => withRunStarted(record, { session, holder, keptForItsHolder, newestOfItsProcess }, read), timing);
    },
    newestConversation: async (member, holder) => newestUnder((await readWakeRecord(await ownFoldersOf(folder, member))).record, holder),
    commitWake: (member, { session, ids, at, follows, holder }) => changeWakeRecord(folder, member, (record, read) => withWake(record, { session, ids, at, follows, holder, heldElsewhereFrom: heldElsewhereFrom(timing) }, read), timing),
    releaseHandOver: async (member, { session, ids, holder }) => {
      await changeWakeRecord(folder, member, (record, read) => withHandOverReleased(record, { session, ids, holder }, read), timing);
    },
    show: (reader, id) => show(folder, reader, id),
    armedReceiver: members.armedReceiver,
    unreadCount: (member, session, holder) => unreadCount(folder, member, { session: requireSessionId(session), holder, heldElsewhereFrom: heldElsewhereFrom(timing) }),
    lastWake: async (member) => lastWakeOf((await readWakeRecord(await ownFoldersOf(folder, member))).record),
    turn: async (member) => (await TURN_RECORDS.read(await ownFoldersOf(folder, member))).record,
    changeTurn: (member, change) => TURN_RECORDS.change(folder, member, change, timing),
    threads: (reader, asked) => threads(folder, reader, asked, members.memberState),
    thread: (reader, id) => threadGiven(folder, reader, id),
    records: (reader, { after } = {}) => readRecords(folder, reader, after),
    mayPost: (member) => grantedToPost(folder, member),
  });
  return { port: asPort(operations), close: launched };
}
