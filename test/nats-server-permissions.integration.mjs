import { test, before, after } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { headers } from '@nats-io/nats-core';
import { jetstreamManager } from '@nats-io/jetstream';
import { BoardId } from '../src/ids.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { mintCredential } from '../src/nats/credential.mjs';
import { requestNotPermitted } from '../src/nats/failures.mjs';
import { REQUESTS, SLOTS, STREAM, THREADS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { connectedAs, managerOf } from './support/places/nats/administrator.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';

const [builder, critic, outsider] = [MEMBERS.builder, MEMBERS.critic, MEMBERS.outsider].map((id) => MemberId.parse(id));
const grants = grantsFrom(GRANTS);
const natsServer = natsServerPerFile();
let server;
let admin;

/**
 * These cases reach the server with nothing of the board's own between: a NATS client holding a
 * member's issued credential, doing what the board's commands never would. What they assert is what
 * the server keeps, so they hold only while the member's permissions refuse.
 */
before(async () => {
  server = await natsServer.account();
  admin = await connectedAs(server, server.admin);
});

after(() => admin?.close());

async function asMember(t, member, under = grants) {
  const { credential } = await mintCredential({ account: server.account, signingSeed: server.signingSeed, grants: under, member });
  const nc = await connectedAs(server, credential, { inboxPrefix: SUBJECTS.inboxPrefix(member) });
  t.after(() => nc.close());
  return nc;
}

/** The text last stored at `subject`, null where the stream holds none there. */
async function storedOn(stream, subject) {
  const jsm = await jetstreamManager(admin);
  return (await jsm.streams.getMessage(stream, { last_by_subj: subject }))?.string() ?? null;
}

/** Holds for the server's refusal of a request because the user may not publish to its subject, or to `subject` alone where the case names one. */
const refusesPublishing = (subject) => (error) => {
  const violation = requestNotPermitted(error);
  assert.deepEqual([violation?.operation, violation?.subject], ['publish', subject ?? violation?.subject], String(error));
  return true;
};

/** Writes at `subject` as a client may and as the board's commands never would, and sees the server refuse it: a write it took would be answered by the stream. */
async function refusedToWrite(nc, subject, payload, options) {
  await assert.rejects(nc.request(subject, payload, options), refusesPublishing(subject), subject);
}

/** Holds for the server's answer that a stream has no consumer of the name asked about. */
const saysNoConsumer = (error) => error.name === 'ConsumerNotFoundError';

test("A1 a member's credential writes no request in another member's slots, and no record of the board", async (t) => {
  const critics = await asMember(t, critic);
  const forged = { to: builder, id: BoardId.fresh(systemClock), from: critic };
  const asBuilder = { to: critic, id: BoardId.fresh(systemClock), from: builder };
  const subjects = [
    [REQUESTS, SUBJECTS.request(builder, 0)],
    [STREAM, SUBJECTS.post(asBuilder)],
    [STREAM, SUBJECTS.post(forged)],
    [STREAM, SUBJECTS.fact('read', forged)],
  ];
  for (const [, subject] of subjects) await refusedToWrite(critics, subject, JSON.stringify({ kind: 'post', to: critic.toString(), text: 'forged' }));
  for (const [stream, subject] of subjects) assert.equal(await storedOn(stream, subject), null, subject);
});

test("A2 a member's credential reads no record of a message it is neither party to nor granted, by a get or a listing", async (t) => {
  const address = { to: critic, id: BoardId.fresh(systemClock), from: builder };
  await (await jetstreamManager(admin)).jetstream().publish(SUBJECTS.post(address), JSON.stringify({ text: 'between the builder and the critic' }));
  const outsiders = await jetstreamManager(await asMember(t, outsider), { checkAPI: false });
  await assert.rejects(outsiders.direct.getMessage(STREAM, { last_by_subj: SUBJECTS.post(address) }), refusesPublishing());
  await assert.rejects(outsiders.consumers.add(STREAM, { filter_subject: SUBJECTS.postsTo(critic), deliver_subject: `${SUBJECTS.inboxPrefix(outsider)}.listing` }), refusesPublishing());
});

test('A58 the server lets a member list the posts and the unread entries of an inbox it is granted, and refuses it those of one it is not', async (t) => {
  const inboxOf = { members: { ...GRANTS.members, [MEMBERS.outsider]: { address: [MEMBERS.critic], inbox: [MEMBERS.critic] } } };
  const outsiders = await jetstreamManager(await asMember(t, outsider, grantsFrom(inboxOf)), { checkAPI: false });
  const listed = async (stream, filter) => {
    const name = SUBJECTS.views(outsider)[0];
    const { config } = await outsiders.consumers.add(stream, { name, filter_subject: filter, deliver_subject: `${SUBJECTS.inboxPrefix(outsider)}.listing`, ack_policy: 'none' });
    await outsiders.consumers.delete(stream, name);
    return config.filter_subject;
  };
  const inbox = (member) => [[STREAM, SUBJECTS.postsTo(member)], ['KV_unread', `$KV.unread.${SUBJECTS.unreadOf(member)}`]];
  for (const [stream, filter] of inbox(critic)) assert.equal(await listed(stream, filter), filter);
  for (const [stream, filter] of inbox(builder)) await assert.rejects(listed(stream, filter), refusesPublishing(), filter);
});

test("a member's credential makes no consumer under another member's listener or view name, on any filter it may read", async (t) => {
  const builders = await jetstreamManager(await asMember(t, builder), { checkAPI: false });
  const ownFilter = SUBJECTS.postsFrom(builder);
  for (const name of [SUBJECTS.listener(critic), ...SUBJECTS.views(critic)]) {
    await assert.rejects(builders.consumers.add(STREAM, { name, filter_subject: ownFilter, ack_policy: 'explicit' }), refusesPublishing(), name);
    await assert.rejects((await jetstreamManager(admin)).consumers.info(STREAM, name), saysNoConsumer, name);
  }
});

test("a member's credential gets nothing by subject from another member's refusals, unread entries, wake record, turn record, entries of threads or list of whom it may address", async (t) => {
  const builders = await jetstreamManager(await asMember(t, builder), { checkAPI: false });
  const js = (await jetstreamManager(admin)).jetstream();
  const address = { to: critic, id: BoardId.fresh(systemClock), from: builder };
  const theirs = [
    [STREAM, SUBJECTS.refused(critic, 'a-request')],
    ['KV_unread', `$KV.unread.run/critic.${address.id}.run.builder`],
    ['KV_wakes', `$KV.wakes.${SUBJECTS.memberKey(critic)}`],
    ['KV_turns', `$KV.turns.${SUBJECTS.memberKey(critic)}`],
    ['KV_addressable', `$KV.addressable.${SUBJECTS.memberKey(critic)}`],
    [THREADS, SUBJECTS.threadEntry(critic, `open.unread.conversation.=.=.1.${address.id}`)],
  ];
  for (const [, subject] of theirs) await js.publish(subject, '{}');
  for (const [stream, subject] of theirs) await assert.rejects(builders.direct.getMessage(stream, { last_by_subj: subject }), refusesPublishing(), subject);
});

test("a member's credential writes a request only to its own named slots, so the server bounds how many it has waiting", async (t) => {
  const builders = await asMember(t, builder);
  const unnamed = ['zzz', '500', String(SLOTS)].map((slot) => SUBJECTS.request(builder, slot));
  for (const subject of unnamed) await refusedToWrite(builders, subject, '{}');
  for (const subject of unnamed) assert.equal(await storedOn(REQUESTS, subject), null, subject);
});

test("a member's credential writes no other member's record, and reads no bucket message by sequence", async (t) => {
  const builders = await asMember(t, builder);
  const theirs = `$KV.presence.${SUBJECTS.memberKey(critic)}`;
  await refusedToWrite(builders, theirs, '{}');
  assert.equal(await storedOn('KV_presence', theirs), null);
  const managed = await jetstreamManager(builders, { checkAPI: false });
  await assert.rejects(managed.streams.getMessage('KV_presence', { seq: 1 }), refusesPublishing());
});

test("a member's credential writes and removes nothing under another member's unread entries, wake record or turn record", async (t) => {
  const builders = await asMember(t, builder);
  const js = (await jetstreamManager(admin)).jetstream();
  const id = BoardId.fresh(systemClock);
  const theirs = [
    ['KV_unread', `$KV.unread.run/critic.${id}.run.builder`],
    ['KV_wakes', `$KV.wakes.${SUBJECTS.memberKey(critic)}`],
    ['KV_turns', `$KV.turns.${SUBJECTS.memberKey(critic)}`],
  ];
  for (const [, subject] of theirs) await js.publish(subject, 'kept');
  for (const [, subject] of theirs) await refusedToWrite(builders, subject, 'forged');
  const removal = headers();
  removal.set('KV-Operation', 'PURGE');
  for (const [, subject] of theirs) await refusedToWrite(builders, subject, '', { headers: removal });
  for (const [stream, subject] of theirs) assert.equal(await storedOn(stream, subject), 'kept', subject);
});

test("a member's credential answers every get about an id it may not read exactly as about an id the board does not hold", async (t) => {
  const js = (await jetstreamManager(admin)).jetstream();
  const unreadable = BoardId.fresh(systemClock);
  const address = { to: builder, id: unreadable, from: critic };
  for (const subject of [SUBJECTS.post(address), SUBJECTS.fact('delivered', address), SUBJECTS.id(unreadable), `board.known.${unreadable}`]) await js.publish(subject, '{}');
  const outsiders = await jetstreamManager(await asMember(t, outsider), { checkAPI: false });
  const answersAbout = async (id) => {
    const probes = [`board.known.${id}`, SUBJECTS.id(id), SUBJECTS.post({ ...address, id }), SUBJECTS.fact('delivered', { ...address, id })];
    return Promise.all(probes.map((subject) => outsiders.direct.getMessage(STREAM, { last_by_subj: subject }).then(
      (message) => (message === null ? 'none' : 'held'),
      (error) => {
        if (requestNotPermitted(error) === undefined) throw error;
        return `refused: ${String(error.message).replaceAll(String(id), '<id>')}`;
      },
    )));
  };
  assert.deepEqual(await answersAbout(unreadable), await answersAbout(BoardId.fresh(systemClock)));
});

test("a member's credential reads the last request in each of its own slots, and none in another member's", async (t) => {
  const builders = await jetstreamManager(await asMember(t, builder), { checkAPI: false });
  const js = (await jetstreamManager(admin)).jetstream();
  const [ownSlot, othersSlot] = [SUBJECTS.request(builder, 3), SUBJECTS.request(critic, 3)];
  await js.publish(ownSlot, 'mine');
  await js.publish(othersSlot, 'theirs');
  assert.equal((await builders.direct.getMessage(REQUESTS, { last_by_subj: ownSlot })).string(), 'mine');
  await assert.rejects(builders.direct.getMessage(REQUESTS, { last_by_subj: othersSlot }), refusesPublishing(), othersSlot);
});

/** A board in an account of its own on the file's server, with the members' grants. */
async function boardInAnAccount(t) {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  return board;
}

test("boards in two accounts on one server share nothing: a member of one sees none of the other's posts, unread messages, armed receiver or wake record", async (t) => {
  const [one, other] = [await boardInAnAccount(t), await boardInAnAccount(t)];
  assert.equal(one.server.url, other.server.url, 'the two accounts are on one server');
  await one.start();
  const session = SessionId.parse('isolated');
  const posted = (await one.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'in the first account'])).value;
  const ones = one.port(critic);
  await ones.recordBaseline(critic, { kind: 'waiter-armed', session, waiter: BoardId.fresh(systemClock), at: 1, until: 2 });
  assert.equal(await ones.commitWake(critic, { session, ids: [posted.id], at: 1, follows: undefined }), true);
  const others = other.port(critic);
  assert.deepEqual([await others.nextUnread(critic, { session: SessionId.parse('other'), timeout: 300 }), await others.posts(critic, builder)], [undefined, []]);
  assert.deepEqual([await others.armedReceiver(critic), await others.lastWake(critic)], [undefined, undefined]);
  const othersAdmin = await managerOf(t, other.server);
  const address = { to: critic, id: BoardId.parse(posted.id), from: builder };
  assert.equal(await othersAdmin.streams.getMessage(STREAM, { last_by_subj: SUBJECTS.post(address) }), null);
});
