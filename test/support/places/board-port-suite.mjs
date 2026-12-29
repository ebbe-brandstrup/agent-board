import { describe, test, beforeEach, afterEach, eventually, settles } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { steppedClock } from '../values/clock.mjs';
import { GRANTS, MEMBERS } from '../values/members.mjs';
import { afterAWholePass } from './pass-marker.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { BoardRefusal, isOfOneMessage } from '../../../src/refusal.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { systemClock } from '../../../src/system-clock.mjs';
import { msOfTime } from '../../../src/time-forms.mjs';

const [orchestrator, builder, critic, outsider] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic, MEMBERS.outsider].map((id) => MemberId.parse(id));
const [session, otherSession] = [SessionId.parse('session-one'), SessionId.parse('session-two')];
const [first, second] = [msOfTime('2026-12-01T10:00:00.000Z'), msOfTime('2026-12-01T10:00:07.250Z')];
/** A length of time that outlasts any case, as a presence lease or a look's timeout, and a presence lease that has lapsed by the time it is asked of. */
const LONG_TTL_MS = 3_600_000;
/** The end of a lease that lasts past any run of the suite, so a member armed with it is present while a case runs. */
const LEASE_PAST_EVERY_RUN = msOfTime('2999-01-01T00:00:00.000Z');
const LAPSED_TTL_MS = 1;
/** How far a case moves the clock of a look at a time: the pause between two of a port's polls, and next to nothing of `LONG_TTL_MS`. */
const A_POLL_MS = 20;
/**
 * How long a look that is expected to end with none waits. Only such a look is given a timeout: a look
 * expected to give a message waits without one, so an adapter that withholds it ends the case at the
 * watchdog rather than passing on a timeout's answer.
 */
const NONE_WITHIN_MS = 300;

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const absentId = () => BoardId.fresh(systemClock);
const idOf = (message) => message?.id.toString();
/** A message id as the port takes it, from its text. */
const asId = (text) => BoardId.parse(text);

/**
 * The board port suite: what every real board promises through its port (`PORT_OPERATIONS`) about
 * storage and order, the observations a receiver's walk is handed, and one case per kind of
 * refusal a port reports, which shows the adapter wires in the rule that decides it. The rules
 * themselves, such as grants and visibility, are their cores' and are not proven again here.
 *
 * Each case opens a board of its own, grants it `GRANTS` and starts its forwarder.
 *
 * @param {() => Promise<{ portAs: (member: MemberId, command?: { timeLimit?: number, clock?: object }) => object, isAWaitForAPost: (longest: number, timeout: number) => boolean, grant: (table: object, name?: string) => Promise<void>,
 *   start: () => Promise<void>, stop: () => Promise<void>, holdDelivery: () => Promise<() => Promise<void>>,
 *   fillOutbox: (member: MemberId) => Promise<void>, close: () => Promise<void> }>} openBoard opens a fresh board:
 *   `portAs(member, command?)` is a port that acts as `member`, opened after every grant it acts under,
 *   as a command with `timeLimit` milliseconds opens it where given, on `clock` where given, and another one at each call;
 *   `isAWaitForAPost(longest, timeout)` says of a port's look given `timeout` milliseconds whether it found nothing
 *   and waits for a post, from the time left of the longest sleep on its clock (`steppedClock`), and is not still on its way there;
 *   `holdDelivery()` keeps the board's forwarders from deciding anything, as one stopped part way would,
 *   and resolves to a function that lets them go on; `grant(table, name?)`
 *   writes a grants table; `start()` starts a forwarder and `stop()` stops every one; `fillOutbox(member)`
 *   places as many requests for the member as the board holds waiting, while no forwarder runs;
 *   `close()` closes the ports and the board
 * @param {{ capabilities: { refusesImpersonation: true | string, refusesListenOutsideGrants: true | string }, verifiesSenders: { withoutUser: string } }} traits
 *   the board factory's own: whether one member's caller is refused acting as another, or the reason it
 *   is not; whether a member the grants no longer define is refused a listen by the grants, or the
 *   reason it is not; and what the board verifies a sender whose grants entry names no user by
 */
export function boardPortSuite(openBoard, { capabilities, verifiesSenders }) {
  describe('the board port', () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(GRANTS);
      await board.start();
    });
    afterEach(() => board.close());

    const portAs = (member = critic) => board.portAs(member);
    const post = async (text, { from = builder, to = critic, replyTo } = {}) => {
      const { id, thread } = await portAs(from).post({ from, to, text, replyTo: replyTo === undefined ? undefined : asId(replyTo) });
      return { id: id.toString(), thread: thread.toString() };
    };
    const read = async (id) => assert.deepEqual(await portAs(critic).markRead(asId(id), critic), { recorded: true });
    const nextId = async (port, options) => idOf(await port.nextUnread(critic, { session, ...options }));
    const noneNext = async (port, options) => assert.equal(idOf(await port.nextUnread(critic, { session, timeout: NONE_WITHIN_MS, ...options })), undefined);
    const afterAPass = () => afterAWholePass(async () => {
      const marker = await portAs(builder).post({ from: builder, to: orchestrator, text: 'a pass marker' });
      return { delivered: marker.queued === undefined, id: marker.id.toString(), answer: marker };
    });
    const commit = async (port, ids, to = session, at = first) => port.commitWake(critic, { session: to, ids, at, follows: await port.lastWake(critic) });
    /** Arms `receiver` as the critic's until `until` by recording its arming in place of the one the port reads armed, as a receiver does. */
    const armedOn = async (port, receiver, until = first + LONG_TTL_MS) => port.recordBaseline(critic, { kind: 'waiter-armed', session, waiter: receiver, at: first, until, replaces: await port.armedReceiver(critic) });

    test('the next unread is the oldest post to the member that is not read, and it stays next until it is, with what the board verified its sender by', async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two')];
      assert.deepEqual([await nextId(port), await nextId(port)], [one.id, one.id]);
      await read(one.id);
      assert.equal(typeof (await port.facts(critic, asId(one.id))).read, 'string');
      const message = await port.nextUnread(critic, { session });
      assert.deepEqual([idOf(message), message.from.toString(), message.thread.toString(), message.text, message.verifiedBy], [two.id, builder.toString(), two.thread, 'two', verifiesSenders.withoutUser]);
    });

    test('a look passes over the messages it is told to, as a receiver gathering a wake does, writing nothing, and one given no time to wait gives a message already waiting', async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two')];
      assert.equal(await nextId(port, { except: [one.id] }), two.id);
      assert.equal(await nextId(port, { except: [one.id], timeout: 0 }), two.id);
      await noneNext(port, { except: [one.id, two.id] });
      assert.equal(await nextId(port), one.id);
    });

    test('a wait with nothing unread ends with none at its timeout, and a post made during it ends it', async ({ signal }) => {
      await noneNext(portAs());
      const clock = steppedClock();
      let answer;
      const waiting = board.portAs(critic, { clock }).nextUnread(critic, { session, timeout: LONG_TTL_MS }).finally(() => { answer = waiting; });
      waiting.catch(() => {});
      const waitsOrAnswers = () => {
        if (answer !== undefined || board.isAWaitForAPost(clock.longest(), LONG_TTL_MS)) return true;
        clock.advance(A_POLL_MS);
        return false;
      };
      await eventually(signal, waitsOrAnswers, Boolean, 'the look waits for a post');
      assert.equal(answer, undefined, 'the look goes on while there is no post');
      const posted = await post('during the wait');
      const answers = () => {
        clock.advance(A_POLL_MS);
        return answer !== undefined;
      };
      await eventually(signal, answers, Boolean, 'the post made during the wait ends it');
      assert.equal(idOf(await answer), posted.id);
    });

    test("a committed wake's messages are left out for that session's run alone and stay unread, and the wake is the member's last", async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two')];
      assert.equal(await port.lastWake(critic), undefined);
      assert.equal(await commit(port, [one.id]), true);
      assert.deepEqual([await nextId(port), await nextId(port, { session: otherSession })], [two.id, one.id]);
      assert.deepEqual(Object.keys(await port.facts(critic, asId(one.id))), ['delivered']);
      assert.equal(await commit(port, [two.id], session, second), true);
      await noneNext(port);
      assert.equal(await portAs().lastWake(critic), second);
    });

    test("the unread count of a session's run is how many posts the next unread would give it, one after another", async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two'), await post('three')];
      assert.equal(await port.unreadCount(critic, session), 3);
      await commit(port, [one.id]);
      assert.deepEqual([await port.unreadCount(critic, session), await port.unreadCount(critic, otherSession)], [2, 3]);
      await read(two.id);
      assert.deepEqual([await port.unreadCount(critic, session), await port.unreadCount(critic, otherSession)], [1, 2]);
    });

    test('a wake holding a message already handed to the run is refused whole, recording nothing, and of wakes committed at once with the same message exactly one is', async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two')];
      await commit(port, [one.id]);
      assert.equal(await commit(port, [two.id, one.id], session, second), false);
      assert.deepEqual([await nextId(port), await port.lastWake(critic)], [two.id, first]);
      assert.equal(await commit(port, [one.id], otherSession), true);
      const racing = SessionId.parse('racing');
      const ports = Array.from({ length: 6 }, () => portAs());
      const answers = await Promise.all(ports.map((each) => commit(each, [two.id], racing)));
      assert.deepEqual(answers.filter(Boolean), [true]);
    });

    test("a wake, with messages or without, that follows a last wake no longer the member's, as when another receiver woke the session meanwhile, is refused, recording nothing", async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two')];
      await commit(port, [one.id]);
      assert.equal(await port.commitWake(critic, { session, ids: [two.id], at: second, follows: undefined }), false);
      assert.deepEqual([await nextId(port), await port.lastWake(critic)], [two.id, first]);
      assert.equal(await port.commitWake(critic, { session, ids: [], at: second, follows: undefined }), false);
      assert.equal(await port.lastWake(critic), first);
      assert.equal(await port.commitWake(critic, { session, ids: [], at: second, follows: first }), true);
      assert.equal(await port.commitWake(critic, { session, ids: [two.id], at: second + 1, follows: second }), true);
      await noneNext(port);
      assert.equal(await port.lastWake(critic), second + 1);
    });

    test("receivers starting new runs of a member's sessions at once each start theirs, so every one of those sessions is given again what its run was handed", async () => {
      const port = portAs();
      const [one] = [await post('one'), await post('two')];
      const sessions = Array.from({ length: 6 }, (_, index) => SessionId.parse(`started-${index}`));
      for (const each of sessions) await port.commitWake(critic, { session: each, ids: [one.id], at: first, follows: await port.lastWake(critic) });
      const ports = sessions.map(() => portAs());
      await Promise.all(ports.map((each, index) => each.startRun(critic, sessions[index])));
      assert.deepEqual(await Promise.all(sessions.map((each) => nextId(port, { session: each }))), sessions.map(() => one.id));
    });

    test("a new run of a session is handed nothing yet, so it is given again what it never read, and the member's other sessions keep what theirs were handed", async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two')];
      for (const to of [session, otherSession]) await commit(port, [one.id], to);
      await commit(port, [two.id]);
      await port.startRun(critic, session);
      assert.equal(await nextId(port), one.id);
      assert.equal(await commit(port, [one.id]), true);
      assert.deepEqual([await nextId(port), await nextId(port, { session: otherSession })], [two.id, two.id]);
      assert.equal(await port.lastWake(critic), first);
    });

    test('a run kept for the harness process holding it goes on where that process starts a receiver again, is handed nothing as another process holds it, starts anew where another does, and is passed over by another conversation of the process until it starts anew, those conversations named in the order they were last prompted', async () => {
      const port = portAs();
      const [holder, another] = [{ host: 'a-host', pid: 41, startedAt: '1798059838.207102' }, { host: 'a-host', pid: 42, startedAt: '1798059838.207102' }];
      const one = await post('one');
      const handedAt = msOfTime((await portAs(builder).facts(builder, one.id)).delivered);
      await port.startRun(critic, session, { holder, keptForItsHolder: true });
      assert.deepEqual(await port.conversationsUnder(critic, holder), { prompted: [], holding: [] });
      await port.commitWake(critic, { session, ids: [one.id], at: handedAt, follows: await port.lastWake(critic), holder });
      await port.startRun(critic, session, { holder, keptForItsHolder: true });
      await noneNext(port, { holder });
      await port.startRun(critic, otherSession, { holder, keptForItsHolder: true, prompted: true });
      assert.deepEqual(await port.conversationsUnder(critic, holder), { prompted: [otherSession.toString()], holding: [{ session: session.toString(), since: handedAt }] });
      assert.deepEqual(await port.conversationsUnder(critic, another), { prompted: [], holding: [] });
      await noneNext(port, { session: otherSession, holder });
      assert.equal(await port.unreadCount(critic, otherSession, holder), 0);
      assert.equal(await port.commitWake(critic, { session: otherSession, ids: [one.id], at: handedAt + 1, follows: await port.lastWake(critic), holder }), false);
      assert.deepEqual([await nextId(port, { holder: another, timeout: NONE_WITHIN_MS }), await port.unreadCount(critic, session, another), await port.unreadCount(critic, session, holder)], [one.id.toString(), 1, 0]);
      await port.startRun(critic, session, { holder, keptForItsHolder: false });
      assert.equal(await nextId(port, { session: otherSession, holder }), one.id);
      await port.startRun(critic, session, { holder: another, keptForItsHolder: true });
      assert.equal(await nextId(port), one.id);
    });

    test("a hand-over released from a run is given to it again, and the member's last wake, the run's other hand-overs and other sessions' runs stay", async () => {
      const port = portAs();
      const [one, two] = [await post('one'), await post('two')];
      await commit(port, [one.id], otherSession);
      await commit(port, [one.id, two.id], session, second);
      await port.releaseHandOver(critic, { session, ids: [one.id] });
      assert.deepEqual([await nextId(port), await nextId(port, { session: otherSession })], [one.id, two.id]);
      await noneNext(port, { except: [one.id] });
      assert.equal(await port.lastWake(critic), second);
    });

    test("a run's hand-over of a message goes once the board holds its read, so the record keeps only what is handed and unread", async () => {
      const port = portAs();
      const one = await post('one');
      await commit(port, [one.id]);
      await read(one.id);
      assert.equal(await commit(port, [one.id], session, second), true);
    });

    test('a read the member has asked for while no forwarder runs is answered queued, leaves the message unread until it is recorded, and is recorded once one runs', async ({ signal }) => {
      const port = portAs();
      const posted = await post('read while the board is down');
      await board.stop();
      assert.deepEqual(await port.markRead(asId(posted.id), critic), { recorded: false, queued: 'no-forwarder' });
      assert.equal(await nextId(port), posted.id);
      await board.start();
      await eventually(signal, () => port.facts(critic, asId(posted.id)), ({ read: at }) => at !== undefined, 'the queued read is recorded');
      await noneNext(port);
    });

    test('acknowledging a taken message does not settle it as read, once the board holds the acknowledgement', async () => {
      const port = portAs();
      const [posted, later] = [await post('listened to'), await post('taken after it')];
      const taken = await port.take(critic);
      assert.equal(idOf(taken.message), posted.id);
      await taken.ack();
      await afterAPass();
      assert.equal(idOf((await port.take(critic)).message), later.id);
      assert.equal(await nextId(port), posted.id);
    });

    test('a message taken and not acknowledged holds back the later ones until it is acknowledged', async () => {
      const port = portAs();
      const [one, two] = [await post('first'), await post('second')];
      const taken = await port.take(critic);
      assert.equal(idOf(taken.message), one.id);
      const before = await port.take(critic, { timeout: NONE_WITHIN_MS });
      assert.ok([undefined, one.id].includes(idOf(before?.message)), `taken before the acknowledgement: ${idOf(before?.message)}`);
      await taken.ack();
      assert.equal(idOf((await port.take(critic)).message), two.id);
    });

    test('a post is shown whole by its id, a reply is on its parent\'s thread and answers it, and a member\'s posts are listed oldest first', async () => {
      const asked = await post('ready for review');
      const answered = await post('reviewed', { from: critic, to: builder, replyTo: asked.id });
      const later = await post('another');
      assert.deepEqual([asked.thread, answered.thread], [asked.id, asked.id]);
      const shown = await portAs(critic).show(critic, asId(asked.id));
      assert.deepEqual([shown.id, shown.from, shown.to, shown.thread, shown.text].map(String), [asked.id, builder, critic, asked.id, 'ready for review'].map(String));
      assert.deepEqual(Object.keys(await portAs(builder).facts(builder, asId(asked.id))).sort(), ['answered', 'delivered', 'read']);
      assert.deepEqual((await portAs(critic).posts(critic, builder)).map(({ id, text }) => [id.toString(), text]), [[asked.id, 'ready for review'], [later.id, 'another']]);
    });

    test("a member's own posts after a message to it are those the board stored after that message alone, and one whose message it may not read is refused unknown-message", async () => {
      const mine = (text, replyTo) => post(text, { from: critic, to: builder, replyTo });
      await mine('sent before it was asked');
      const asked = await post('is it done?');
      const [answer, later] = [await mine('done', asked.id), await mine('and more')];
      const between = await post('between others', { from: orchestrator, to: builder });
      const after = async (id) => (await portAs(critic).posts(critic, critic, { after: asId(id) })).map(({ id: each, replyTo }) => [String(each), String(replyTo)]);
      assert.deepEqual(await after(asked.id), [[answer.id, asked.id], [later.id, 'undefined']]);
      assert.deepEqual(await after(later.id), []);
      await assert.rejects(after(between.id), refusedAs('unknown-message'));
    });

    test("a reply by its message's recipient records the message read with its answer, so the run it was handed to lets it go and no later run is handed it", async () => {
      const port = portAs();
      const asked = await post('handed over, not yet shown');
      assert.equal(await commit(port, [asked.id]), true);
      await post('re', { from: critic, to: builder, replyTo: asked.id });
      const { read: at, answered } = await portAs(builder).facts(builder, asId(asked.id));
      assert.deepEqual([typeof at, at], ['string', answered]);
      assert.equal(await commit(port, [asked.id], session, second), true, 'the run no longer holds it handed');
      await port.startRun(critic, session);
      await noneNext(port);
    });

    test('a member the grants let address someone may post, and one they let address no one may not', async () => {
      assert.deepEqual([await portAs(builder).mayPost(builder), await portAs(outsider).mayPost(outsider)], [true, false]);
    });

    test('A7 a heartbeat makes its member present to every reader until its time to live lapses, and a heartbeat of no time to live withdraws it at once', async ({ signal }) => {
      const readers = [portAs(builder), portAs(outsider)];
      const presentTo = () => Promise.all(readers.map(async (reader) => (await reader.present(critic)).present));
      assert.deepEqual(await presentTo(), [false, false]);
      await portAs(critic).heartbeat(critic, LAPSED_TTL_MS);
      await eventually(signal, presentTo, (present) => present.every((one) => one === false), 'the member is no longer present to any reader once its time to live lapses');
      await portAs(critic).heartbeat(critic, LONG_TTL_MS);
      assert.deepEqual(await presentTo(), [true, true]);
      await portAs(critic).heartbeat(critic, 0);
      assert.deepEqual(await presentTo(), [false, false]);
    });

    test('the receiver armed last is the armed one, for its member alone', async () => {
      const port = portAs();
      const [earlier, newer] = [BoardId.fresh(systemClock), BoardId.fresh(systemClock)];
      await armedOn(port, earlier);
      assert.equal((await port.armedReceiver(critic))?.toString(), earlier.toString());
      await armedOn(port, newer);
      assert.equal((await portAs().armedReceiver(critic))?.toString(), newer.toString());
      assert.equal(await portAs(builder).armedReceiver(builder), undefined);
    });

    // A replica that has not seen the member's last write cannot be arranged on one server, so this case holds each
    // board's answer to the member's own look; that the look sees past a lagging read is held by the operations' unit cases.
    test("a member's own presence, looked at right after its arming, is present for the arming's session and names the receiver armed last", async () => {
      const [earlier, newer] = [BoardId.fresh(systemClock), BoardId.fresh(systemClock)];
      await armedOn(portAs(), earlier, LEASE_PAST_EVERY_RUN);
      await armedOn(portAs(), newer, LEASE_PAST_EVERY_RUN);
      const { present, receiver, session: of } = await portAs().ownPresence(critic);
      assert.deepEqual([present, receiver?.toString(), of?.toString()], [true, newer.toString(), session.toString()]);
    });

    test("a member's own presence given the record its turn event left is what a look at the board then gives", async () => {
      const port = portAs();
      await armedOn(port, BoardId.fresh(systemClock), LEASE_PAST_EVERY_RUN);
      const written = await port.recordLayer(critic, { kind: 'turn-started', session, at: first, turnLease: LONG_TTL_MS });
      const given = await port.ownPresence(critic, { written });
      assert.deepEqual([given.present, given.receiverAttached], [true, true]);
      assert.deepEqual(given, await port.ownPresence(critic));
    });

    test('of receivers armed at once in place of the same one, exactly one is answered that it is the armed one, and it stays so', async () => {
      const replaces = BoardId.fresh(systemClock);
      await armedOn(portAs(), replaces);
      const armings = Array.from({ length: 16 }, () => ({ receiver: BoardId.fresh(systemClock), port: portAs() }));
      for (const { port } of armings) assert.equal((await port.armedReceiver(critic)).toString(), replaces.toString());
      const answers = await Promise.all(armings.map(({ receiver, port }) => port.recordBaseline(critic, { kind: 'waiter-armed', session, waiter: receiver, at: first, until: first + LONG_TTL_MS, replaces })));
      const armed = armings.map(({ receiver }) => receiver.toString()).filter((receiver, at) => answers[at].waiter.toString() === receiver);
      assert.equal(armed.length, 1, `answered as armed: ${armed}`);
      assert.equal((await portAs().armedReceiver(critic)).toString(), armed[0]);
    });

    test('what a member the grants no longer define asks for its messages or another\'s posts is refused not-granted, saying the grants do not define it', { skip: capabilities.refusesListenOutsideGrants === true ? false : capabilities.refusesListenOutsideGrants }, async () => {
      const port = portAs(critic);
      const { id } = await post('to a member about to be dropped');
      const { [critic.toString()]: _dropped, ...others } = GRANTS.members;
      await board.grant({ members: others });
      const refusedAsUndefined = (error) => refusedAs('not-granted')(error) && /is not a member the grants define/.test(error.message);
      await assert.rejects(port.take(critic, { timeout: NONE_WITHIN_MS }), refusedAsUndefined);
      await assert.rejects(port.nextUnread(critic, { session, timeout: NONE_WITHIN_MS }), refusedAsUndefined);
      await assert.rejects(port.unreadCount(critic, session), refusedAsUndefined);
      await assert.rejects(port.markRead(asId(id), critic), refusedAsUndefined);
      await assert.rejects(port.inbox(critic, critic, { unread: false }), refusedAsUndefined);
      await assert.rejects(port.posts(critic, builder), refusedAsUndefined);
    });

    test("a member may not commit another member's wake, release its hand-overs, nor read its wake record", { skip: capabilities.refusesImpersonation === true ? false : capabilities.refusesImpersonation }, async () => {
      const handed = await post('handed to the critic');
      assert.equal(await commit(portAs(critic), [handed.id]), true);
      const port = portAs(builder);
      await assert.rejects(port.commitWake(critic, { session, ids: [], at: second, follows: first }), refusedAs('not-granted'));
      await assert.rejects(port.releaseHandOver(critic, { session, ids: [asId(handed.id)] }), refusedAs('not-granted'));
      await assert.rejects(port.lastWake(critic), refusedAs('not-granted'));
      assert.equal(await portAs(critic).lastWake(critic), first);
      assert.equal(await portAs(critic).nextUnread(critic, { session, timeout: 0 }), undefined, 'the hand-over stays');
    });

    test("an operation the grants do not allow is refused not-granted: a post to a member its sender may not address, writing nothing, the board's records to a member that may post, and, while no forwarder runs, a listing of a member its reader may not read and a read by a reader that may read the message and is not its recipient", async () => {
      await assert.rejects(portAs(critic).post({ from: critic, to: outsider, text: 'not for you' }), refusedAs('not-granted'));
      await assert.rejects(portAs(builder).records(builder, {}), (error) => refusedAs('not-granted')(error) && error.message === `${builder} may post, and the board gives its records only to a member that posts nothing`);
      assert.deepEqual(await portAs(orchestrator).posts(orchestrator, critic), []);
      const posted = await post('to the critic');
      await board.stop();
      await assert.rejects(portAs(critic).posts(critic, orchestrator), refusedAs('not-granted'));
      await assert.rejects(portAs(orchestrator).markRead(asId(posted.id), orchestrator), (error) => refusedAs('not-granted')(error) && isOfOneMessage(error));
    });

    test("a read the forwarder has not decided by its command's deadline is answered queued for the time limit, and the forwarder records it once it may", async ({ signal }) => {
      const posted = await post('read past the deadline');
      const letGo = await board.holdDelivery();
      try {
        const clock = steppedClock();
        const timed = board.portAs(critic, { timeLimit: LONG_TTL_MS, clock });
        assert.equal(idOf(await timed.show(critic, asId(posted.id))), posted.id, 'the port has reached the board');
        let answer;
        const reading = timed.markRead(asId(posted.id), critic).finally(() => { answer = reading; });
        reading.catch(() => {});
        await eventually(signal, () => answer !== undefined || clock.sleeping() > 0, Boolean, 'the read waits for its decision');
        assert.equal(answer, undefined, 'the read goes on while its command has time left');
        clock.advance(LONG_TTL_MS);
        assert.deepEqual(await settles(signal, reading, 'the read is answered at the deadline'), { recorded: false, queued: 'time-limit' });
      } finally {
        await letGo();
      }
      await eventually(signal, async () => (await portAs(critic).facts(critic, asId(posted.id))).read, (read) => read !== undefined, 'the forwarder records the read once it may decide');
    });

    test('a message the board does not hold is refused unknown-message by show and by a read, while no forwarder runs as while one does, and has no facts', async () => {
      const absent = absentId();
      const port = portAs(critic);
      await assert.rejects(port.show(critic, absent), refusedAs('unknown-message'));
      await assert.rejects(port.markRead(absent, critic), (error) => refusedAs('unknown-message')(error) && isOfOneMessage(error));
      await board.stop();
      await assert.rejects(port.show(critic, absent), refusedAs('unknown-message'));
      await assert.rejects(port.markRead(absent, critic), (error) => refusedAs('unknown-message')(error) && isOfOneMessage(error));
      assert.deepEqual(await port.facts(critic, absent), {});
    });

    test('a post whose sender has as many requests waiting as the board holds is refused outbox-full', async () => {
      await board.stop();
      await board.fillOutbox(builder);
      await assert.rejects(portAs(builder).post({ from: builder, to: critic, text: 'one too many' }), refusedAs('outbox-full'));
    });

    test('a reply to a message the board does not hold is refused unknown-parent, writing nothing', async () => {
      await assert.rejects(portAs(builder).post({ from: builder, to: critic, text: 'in reply', replyTo: absentId() }), refusedAs('unknown-parent'));
      assert.deepEqual(await portAs(builder).posts(builder, builder), []);
    });

    test('a post made again under its own id with other text while no forwarder runs is refused id-reused, and the first text is the one delivered once one runs', async () => {
      const id = absentId();
      const port = portAs(builder);
      await board.stop();
      assert.equal((await port.post({ from: builder, to: critic, text: 'the first text', id })).queued, 'no-forwarder');
      await assert.rejects(port.post({ from: builder, to: critic, text: 'other text', id }), refusedAs('id-reused'));
      await board.start();
      const message = await portAs(critic).nextUnread(critic, { session });
      assert.deepEqual([idOf(message), message.text], [id.toString(), 'the first text']);
    });

    test('a post made again under its own id is that post, and one under the same id with other text is refused id-reused', async () => {
      const id = absentId();
      const port = portAs(builder);
      const made = await port.post({ from: builder, to: critic, text: 'the first text', id });
      assert.deepEqual(await port.post({ from: builder, to: critic, text: 'the first text', id }), made);
      await assert.rejects(port.post({ from: builder, to: critic, text: 'other text', id }), refusedAs('id-reused'));
      assert.deepEqual((await port.posts(builder, builder)).map(({ id: each, text }) => [each.toString(), text]), [[id.toString(), 'the first text']]);
    });
  });
}
