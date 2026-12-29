import { withRetirement } from './member-state.mjs';
import { requireWithinLimit } from './text-limit.mjs';

/**
 * The board port: the operations every adapter provides, in the board's own terms. Member
 * arguments are `MemberId` values; message ids are text.
 *
 * A message is settled two ways, for two kinds of consumer. A consumer that listens settles what
 * it takes by acknowledging it (`take`), whatever became of the message. A member's receiver settles
 * nothing: a message is settled for its member once it is no longer unread (`isUnread`): by its read,
 * which only the session's own prompt-side event writes, or by its return to its sender, which the
 * forwarder writes where the member is retired. A receiver commits each wake whole, with the messages
 * it hands to its session's run, before making it (`commitWake`), and never takes a message already handed to that run (`nextUnread`). A run is the session
 * as one holder keeps it, such as one process of its harness, and a new run starts with none of the
 * earlier runs were handed (`startRun`), since what was handed into a holder that has ended may have
 * ended with it. So a message is handed to each run of the member's sessions at most once, apart from a run's
 * start, which is not ordered against the run's other receivers, to the member's sessions at
 * least once until it is read or returned, and read once. Whether a run is handed a message again
 * never depends on its read being recorded.
 *
 * A message the board holds and cannot read, as where its record was damaged, harms only those it
 * concerns. Where the board gives messages one after another (`take`, `nextUnread`, `posts`, `inbox`, `records`),
 * it gives in the message's place `{ id, unreadable }`, `unreadable` saying so without quoting anything
 * stored, and goes on to the next; it is acknowledged and marked read or returned as any other, and
 * given until it is. A request that names the one message and needs what cannot be read is refused `bad-record`, as
 * of the one message (`ofOneMessage`), at once, where the member may read the message, and is otherwise answered
 * as of a message the board does not hold. A fact the board holds and cannot read is held: a message
 * whose read cannot be read has been read, and one whose return cannot be read has been returned.
 *
 * - `post({ from, to, text, replyTo?, id?, thread?, fields?, attachments?, filedBy?, recordedBy? })` resolves to `{ id, thread }` once the board has stored
 *   the post and its delivered fact; refuses a post the grants do not allow, `retired` one to a
 *   retired member that the board does not hold, and `unknown-parent` a reply to a message the sender may not read, as to one the board does not hold. It waits for the
 *   forwarder's decision for as long as a forwarder's record is live, and resolves
 *   `{ id, queued: 'no-forwarder' }` where none is or the live one lapses: the request is on the
 *   board, and is delivered once a forwarder runs. A waiting post asks whether a forwarder is live
 *   once a quarter of the forwarder's lease, so a forwarder stopped gracefully, which removes its
 *   record, costs a post waiting for it up to that long before it answers `queued`. `id` is the
 *   caller's own id, and the request under it is the first one written: a post under an id the
 *   board holds, or has a request for, with everything its sender gives the same is that
 *   post, answered as the first was, and one with any of it different is refused `id-reused`,
 *   nothing written. Where the board cannot be reached before the request is written, it is
 *   refused `no-board`, with no id: nothing was posted. Where the board cannot be reached once the
 *   request is written, the post tries to reach it again for the connection lease, and resolves
 *   `{ id, queued: 'unreachable', why }` where the request is known to be written and the board stays
 *   out of reach, or answers and refuses every check of it, `why` being the board's own reason; where the write itself may or may not have landed, it first looks for the post
 *   and for the forwarder's refusal of it, writes it again under the same request name, and where
 *   the board stays out of reach it is refused `unconfirmed` with its `id`, saying to post again
 *   with `--id <id>`, which is the same post whether or not the first reached the board.
 *   `thread` puts it in a thread the board holds, refused `unknown-thread` where neither member is in that
 *   thread's first post, as for one the board does not hold; `fields` are its sender's own
 *   (`postFields`), `attachments` the path of each file sent with it as `to` sees it, refused
 *   `no-attachments` where one is not in the post's own folder among the files of `to`, and `filedBy` how a post made from a turn was filed. `recordedBy`, which is `to`,
 *   is the member that records what `from` said to it, and is then the caller: the post is delivered
 *   and read as it is recorded, and is refused `not-granted` where the grants do not let it record `from`.
 * - `recordInTheLog(member, { about, request })` asks for a fact that can happen again, as
 *   `forwarder/requests.mjs` makes the request: that the post `about` be in another thread
 *   (`fileRequest`), or the member's word on the thread `about`, which project and effort it belongs to
 *   (`placeRequest`), that it is finished for the member (`finishRequest`) or is not (`reopenRequest`).
 *   It resolves as `markRead` does. Refused `unknown-message` for a post the member may not read,
 *   `not-granted` for one it may read and not move, and `unknown-thread` for a thread the board does not
 *   hold, the post may not join, or the member never had a post in.
 * - `take(member, { timeout? })` resolves to the member's next message not yet acknowledged, which one it
 *   recorded itself never is, as
 *   `{ message: { id, from, thread, text, verifiedBy, project?, effort?, fields?, attachments? }, ack() }`, `verifiedBy` being what the
 *   board verified the sender by (`VERIFIED_BY`), waiting at most `timeout` milliseconds where
 *   given, and on NATS past it by as long as the server takes to answer the look under way, 10.25 s
 *   at most; `undefined` when the wait ends with none. A message that waits already is taken
 *   whatever the `timeout`, 0 included, on NATS where the server answers in that time and is reached by the
 *   command's deadline (`Timing`), or within 5 s where that comes sooner. It is refused `no-board` where the server is not
 *   reached by then, or left the wait's last look unanswered. Until `ack()` resolves, no later message is
 *   taken, and the same message is taken again: at once on the local board, and on NATS once its
 *   acknowledgement wait has passed.
 * - `nextUnread(member, { session, holder?, timeout?, except? })` resolves to the oldest message to the
 *   member that is unread (`isUnread`), that was not handed to the current run of `session`, a
 *   `SessionId`, as the harness process `holder` holds it, and whose id is not in `except`, as `{ id, from, thread, text, verifiedBy }`, waiting at most
 *   `timeout` milliseconds where given; `undefined` when the wait ends with none. Acknowledgements do
 *   not count: only a read or a return settles a message here.
 * - `unreadCount(member, session, holder?)` resolves to how many messages `nextUnread` would give the
 *   current run of `session`, as `holder` holds it, now, one after another: those to the member that are
 *   unread and were not handed to the run; `undefined` where the board cannot tell now, as a local board cannot while
 *   its views are lost or damaged.
 * - `startRun(member, session, { holder, keptForItsHolder, prompted })` resolves once a new run of the member's
 *   `session` has started: the run was handed nothing, so `nextUnread` for it gives again each
 *   message that is unread. Where `keptForItsHolder` and the run is held by the
 *   harness process `holder` already, the run goes on as it was. Where `prompted`, `session` is from
 *   then on the last of the conversations prompted under `holder` (`conversationsUnder`). What other sessions' runs were
 *   handed is left as it is.
 * - `conversationsUnder(member, holder)` resolves to `{ prompted, holding }`: the ids of the sessions recorded as prompted
 *   under the harness process `holder`, in the order they last were, and those whose run as it holds them was handed
 *   messages the board still counts as handed, `{ session, since }`, `since` being its last hand-over in milliseconds since the epoch.
 * - `commitWake(member, { session, ids, at, follows, holder })` commits one wake of the member's session
 *   whole: the messages `ids` are handed to the current run of `session`, and `at`, milliseconds
 *   since the epoch, is the member's last wake. `follows` is the member's last wake as the caller
 *   knows it, undefined where it knows of none. It resolves to `true` once the board holds the wake,
 *   and to `false`, recording nothing, where the member's last wake is not `follows`, so a wake that
 *   another came between is never made inside the interval since that one, or where one of `ids` was
 *   handed to the run already, so of receivers of one run committing the same message at once
 *   exactly one is answered `true`. A wake of no ids, as a renewal, is under the same rule. A wake
 *   naming the harness process `holder` hands into the run as that process holds it: a run another
 *   process holds starts anew first. The holder is kept with the run, and goes once the run holds
 *   nothing. Every operation on a run that names `holder` reads and changes the run as that process
 *   holds it: a run another process holds was handed nothing as `holder` holds it, and a run that
 *   names none, or an operation that names none, is the session's run whole. Only the
 *   member commits its wakes; what a run was handed goes once the message is no longer unread or
 *   a new run of the session starts.
 * - `releaseHandOver(member, { session, ids, holder? })` resolves once the messages `ids` are no longer
 *   handed to the current run of `session`, as `holder` holds it, as where handing them over failed, so `nextUnread` gives them to
 *   the run again; the member's last wake, the run's other hand-overs and other sessions' runs stay.
 *   Only the member releases its hand-overs.
 * - `markRead(id, reader)` resolves to `{ recorded: true }` once the board holds a read of the
 *   message, or to `{ recorded: false, queued, why? }` once the board has the reader's request for it and
 *   will record it later, `queued` saying why it waits (`no-forwarder`; `unreachable` where the
 *   board was lost, or answered and refused every check, before the outcome was seen, with the
 *   board's own reason as `why`; or `time-limit` where the port's time limit came
 *   before the forwarder's decision); refuses `unknown-message` for a message
 *   the board does not hold or the reader may not read, the one answer for both, and `not-granted`
 *   for a reader that may read it and is not its recipient, whether or not it can record anything
 *   now. Those two are marked as of the one message (`ofOneMessage`), whether the board
 *   refused them at once or the forwarder recorded them; any other, such as `not-granted` for the
 *   credential or for a reader the grants do not define, would refuse every message alike. A second read changes nothing.
 * - `lastWake(member)` resolves to the time the member's session was last woken, as the last
 *   `commitWake` committed it, or undefined where none was. It answers every reader after a commit
 *   with that time or a later one.
 * - `turn(member)` resolves to the member's turn record (`turn-record.mjs`), the empty one where none
 *   was written, as the last `changeTurn` left it or a later one did. Only the member reads it.
 * - `changeTurn(member, change)` writes the member's turn record as `change` gives it from the record as it is, and
 *   resolves to the record as written. `change` may resolve later, and is asked again on the record as
 *   it then is where another write came between, so of changes made at once none is lost; what
 *   it throws is thrown on, nothing written. Only the member writes it.
 * - `recordBaseline(member, event)` and `recordLayer(member, event)` resolve to the member's record
 *   (`member-record.mjs`) once the event is applied to it (`member-events.mjs`), or undefined where a
 *   `renewed` or a `waiter-ended` found no record. A `waiter-armed` arms its receiver in place of
 *   the one it names as `replaces`, the armed receiver it read before: it makes it the member's armed
 *   receiver, present for its lease, in one write, where the record still holds the one it replaces
 *   or holds none, and leaves the record otherwise. So of receivers armed one after another the
 *   last is armed, and of receivers armed at once exactly one is, the first whose write lands, and
 *   it is armed for every reader after; an arming made again after a newer one landed arms nothing.
 *   A `renewed` or `waiter-ended` applies only to a record that holds its receiver armed, so a
 *   receiver a newer arming retired renews and ends nothing. Each is a compare-and-set of the record
 *   made again on the record as it then is where another write came between, so a write of the
 *   baseline and one of the layer made at once both land. Each refuses `bad-record` for an event
 *   `applyBaseline` or `applyLayer` refuses, and `not-granted` for a caller other than the member:
 *   the local board writes the record only from a state folder that is the member's, and the
 *   networked board only with the member's credential.
 * - `memberState(member)` resolves to `{ state, since?, means }`, the member's state now (`stateOf`) and
 *   what it means (`meaningOfState`), with the
 *   recorded harness process checked on this host; `since` is absent where it is unknown.
 * - `successorOf(member)` resolves to the member that takes the place of `member`, where the grants
 *   retire it, to any caller, and undefined where they do not, as for a member they do not define. It
 *   follows the grants tables as `members` does.
 * - `members(reader)` resolves to whom `reader` may address, in the order of their ids as text, each
 *   `{ id, project?, effort?, role?, files?, recorded?, state, since?, retiredTo? }`: what its entry
 *   in the grants says of it, `recorded` where `reader` may record its messages, its state now, and
 *   its successor where it is retired. It follows the grants tables as they change, on the networked
 *   board once the forwarder has published them. It refuses `not-granted` for a reader the grants do
 *   not define, and on the networked board for one no forwarder has published a list for.
 * - `heartbeat(member, ttl)` renews a waiter lease for a member with no harness, `ttl` milliseconds
 *   from now, as a `heartbeat` event (`applyBaseline`): it takes the member's record where the
 *   member is not present, and leaves it where it is, as a receiver armed and still listening. It
 *   resolves to the presence the record written gives then (`presenceOf`): `{ present: true, until }`,
 *   or `{ present: false }` for a lease of no length.
 * - `facts(reader, id)` resolves to `{ delivered?, read?, answered?, undeliverable?, returned?, filed? }`, as
 *   `factsAnswered` gives them, and to `{}` for a message
 *   the board does not hold and for one the reader may not read, the same answer for both. A message
 *   whose post alone cannot be read has its facts; one with a fact that cannot be read is refused `bad-record`.
 * - `present(member)` resolves to `{ present, receiver?, session?, harness? }`, read from one state
 *   of the member's record: whether the member's state is `working` or `listening`, the receiver that
 *   record holds as its waiter, the session it is about and the harness process it names, each
 *   absent where it holds none. So a receiver's arming, which makes it armed
 *   and present in one write, is never seen armed and not yet present. The read may be of a state
 *   older than the last write, so it may name a receiver older than the one `armedReceiver` names.
 * - `ownPresence(member, { written }?)` resolves as `present` does, with `receiverAttached`, whether that receiver is attached, in a
 *   turn or not, or, where the record names no receiver, whether a heartbeat's lease is live; `receiverEnded`, whether that
 *   receiver's end is recorded; and `servedUntil`, until when a receiver of that session
 *   serves or served, in milliseconds since the epoch, where the record holds it. The first two are always there, false for
 *   a member with no record, and both false for a receiver whose lease lapsed, or whose harness process is gone, with no end recorded. All of it is read from
 *   one state of the member's own record at one moment, as `armedReceiver` reads it, so a member's look
 *   after its own arming sees that arming or a later one. A member acting as itself asks it, as a receiver or a hook does deciding whether its session needs a
 *   receiver of its own; a board may refuse `not-granted` to a caller that is not the member. Given `written`, the record
 *   `recordLayer` or `recordBaseline` resolved to for that member, it answers of that record and asks the board nothing, so a
 *   caller that has just written decides from what its own write left.
 * - `posts(reader, from, { after }?)` resolves to the posts `from` sent, oldest first; given a message's id
 *   as `after`, to those alone that the board stored after that message, at a cost that follows those and not
 *   all `from` sent. It refuses a reader not granted the traffic of `from`, and `unknown-message` as `show`
 *   does for an `after` the reader may not read.
 * - `inbox(reader, whose, { unread })` resolves to the messages sent to `whose`, oldest first, each whole
 *   with its `facts` as `facts` gives them, and `{ id, unreadable }` in the place of one whose post or
 *   facts cannot be read; where `unread` is true, those alone that are unread (`isUnread`). It marks nothing read,
 *   acknowledges nothing and hands nothing to a session. It refuses `not-granted` a reader that is not
 *   `whose` and not granted its inbox, which on the networked board is told from the reader's
 *   credential, so a grant counts once a credential is issued under it.
 * - `show(reader, id)` resolves to the post `id` whole; refuses `unknown-message` for a message the
 *   board does not hold and for one the reader may not read (neither its recipient or its sender, nor
 *   granted its recipient's inbox or its sender's traffic), the same answer for both, so a reader cannot tell them apart.
 * - `records(reader, { after })` resolves to `{ records, position }`: posts and facts of messages the
 *   reader may read (those from it and to it, those from members whose traffic it may read, and those
 *   to members whose inbox it may read), each post with its
 *   `place` in the board's order of posts (`ListedPost`), from the board's start where `after` is
 *   undefined, and otherwise those the read that gave `after` as its `position` had not given. It
 *   may give fewer than all of them, so a reader calls again with each `position` until `records`
 *   is empty, and it may give a record again, so a reader applies
 *   them by id. The position is the board's own text, to be kept and given back as it is. The board
 *   gives its records only to a reader whose grants let it post to no one, as a recorder's do, so
 *   only such a reader's credential carries what reading them takes. Refuses `not-granted` for a
 *   reader the grants do not define or let post, and `bad-position` for an `after` that is not a
 *   position's text, that another board gave, or that this one gave before an older copy of it was put
 *   back in its place. A member the reader stops reading, for a while or for good, keeps its place in
 *   the position, and is read on from there once the reader may read it again; what was given
 *   before stays the reader's.
 * - `threads(reader, { open?, kinds?, project?, effort?, after?, limit? })` resolves to
 *   `{ threads, next?, total? }`, one page of the threads the reader has a post in, sent or received,
 *   the one with the latest post first: each as the reader has it (`threadFor`), with `participants` the
 *   others in it, each `{ id, project?, effort?, role?, state, since?, retiredTo? }`, its fields
 *   those `members` lists it with. What it is asked for is read as `listingAsked` says, and refuses
 *   `bad-position` so; `next` is what
 *   the next page is asked for as `after`, absent on the last. `total`, on the first page of a listing
 *   of `open` threads alone, is `{ threads, unread }`: how many threads match and how many of those
 *   hold a post to the reader that is unread. A thread whose entry cannot be read is given as
 *   `{ id, unreadable }`. A listing gives what the forwarder published, so on NATS it follows a record a moment
 *   after the record was answered, and a move one thread after the other. It refuses `not-granted` as `members` does.
 * - `thread(reader, id)` resolves to the posts from and to the reader that are in the thread `id`
 *   now, in the board's order, each whole with its `facts` as `facts` gives them, and `{ id, unreadable }` in the place of one that cannot
 *   be read. It refuses `unknown-thread` where there is none, the same answer for a thread between
 *   others as for one the board does not hold.
 * - `mayPost(member)` resolves to whether the board takes a post from `member` to any member at all,
 *   as its grants say.
 * - `armedReceiver(member)` resolves to the board id of the member's armed receiver, the one its
 *   record holds as its waiter, or undefined where the member has no record that names one, or none
 *   the member wrote. It answers the same after that receiver has ended, so a receiver armed earlier
 *   never takes the member back. A read of a member's own receiver after its arming sees that
 *   arming or a later one.
 *
 * @typedef {import('./records.mjs').Post & Readonly<{ place: number }>} ListedPost a post as `records`
 *   gives it. `place` is a whole number, greater for a post the board stored later, and the same
 *   every time the post is read; places need not be consecutive. A reply's is greater than its
 *   parent's, since the board stores no reply to a post it does not hold. It is the board's own
 *   order, so it holds where the clocks that wrote the posts' times disagree.
 *
 * @typedef {{ post: Function, take: Function, nextUnread: Function, startRun: Function, conversationsUnder: Function, commitWake: Function, releaseHandOver: Function, markRead: Function, recordInTheLog: Function,
 *   heartbeat: Function, recordBaseline: Function, recordLayer: Function,
 *   memberState: Function, successorOf: Function, members: Function, facts: Function, present: Function, ownPresence: Function, posts: Function, inbox: Function, show: Function,
 *   armedReceiver: Function, unreadCount: Function, lastWake: Function, turn: Function, changeTurn: Function, threads: Function, thread: Function, records: Function,
 *   mayPost: Function }} BoardPort
 */
export const PORT_OPERATIONS = Object.freeze(['post', 'take', 'nextUnread', 'unreadCount', 'startRun', 'conversationsUnder', 'commitWake', 'releaseHandOver', 'markRead', 'recordInTheLog', 'heartbeat', 'recordBaseline', 'recordLayer', 'memberState', 'successorOf', 'members', 'facts', 'present', 'ownPresence', 'posts', 'inbox', 'show', 'armedReceiver', 'lastWake', 'turn', 'changeTurn', 'threads', 'thread', 'records', 'mayPost']);

/**
 * @param {object} implementation an adapter's operations
 * @returns {Readonly<BoardPort>} the operations alone, frozen
 * @throws {TypeError} for an implementation missing one of `PORT_OPERATIONS`
 */
export function asPort(implementation) {
  const missing = PORT_OPERATIONS.filter((name) => typeof implementation[name] !== 'function');
  if (missing.length > 0) throw new TypeError(`a board port needs ${missing.join(', ')}`);
  return Object.freeze(Object.fromEntries(PORT_OPERATIONS.map((name) => [name, implementation[name]])));
}

/**
 * Posts a message through any port, refusing before the port is reached what no adapter takes.
 *
 * @param {BoardPort} port
 * @param {{ from: MemberId, to: MemberId, text: string, replyTo?: BoardId, id?: BoardId, thread?: BoardId, fields?: object, attachments?: readonly string[],
 *   filedBy?: string, recordedBy?: MemberId }} message the message as the port's `post` takes it; `id` is the
 *   caller's own id for the post, which makes posting again after an uncertain answer safe
 * @returns {Promise<{ id: string, thread: string } | { id: string, queued: string, why?: string, means?: string } | { id: string, pending: true, means: string }>} the post's id and thread
 *   once the board holds it, its id and why it waits queued, or `pending: true` where a time limit came first
 * @throws {BoardRefusal} `too-large` for a text over the limit; any refusal of the port's `post`
 */
export async function postMessage(port, message) {
  requireWithinLimit(message.text);
  return port.post(message);
}

/**
 * An answer about what a member is doing, with whom it is retired to where it is: the one way every command
 * and door that gives such an answer says so.
 *
 * @template T
 * @param {BoardPort} port
 * @param {MemberId} member
 * @param {T} answer as `withRetirement` takes it
 * @returns {Promise<ReturnType<typeof withRetirement<T>>>}
 */
export async function saidOfMember(port, member, answer) {
  return withRetirement(answer, { member, successor: await port.successorOf(member) });
}

/**
 * Takes a member's next message and acknowledges it at once, for a caller that has nothing to hand
 * it over to besides its own output. A message taken is given whatever becomes of its
 * acknowledgement: one that does not arrive has the board hand the message again, a duplicate and
 * never a loss.
 *
 * @param {BoardPort} port
 * @param {MemberId} member
 * @param {{ timeout?: number }} wait
 * @returns {Promise<{ id: string, from: MemberId, thread: string, text: string, verifiedBy: string } | { id: string, unreadable: string } | { none: true }>}
 */
export async function listenOnce(port, member, wait) {
  const taken = await port.take(member, wait);
  if (taken === undefined) return { none: true };
  try {
    await taken.ack();
  } catch {
    // the board hands the message again
  }
  return taken.message;
}
