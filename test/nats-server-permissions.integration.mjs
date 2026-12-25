import { test, before, after } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { headers } from '@nats-io/nats-core';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { BoardId } from '../src/ids.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { mintCredential } from '../src/nats/credential.mjs';
import { REQUESTS, SLOTS, STREAM, THREADS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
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
  admin = await connected(server.admin);
});

after(() => admin?.close());

async function connected(credential, member) {
  return connect({
    servers: server.url,
    authenticator: credsAuthenticator(new TextEncoder().encode(credential)),
    ...(member === undefined ? {} : { inboxPrefix: SUBJECTS.inboxPrefix(member) }),
    timeout: 2000,
  });
}

async function asMember(t, member, under = grants) {
  const { credential } = await mintCredential({ account: server.account, signingSeed: server.signingSeed, grants: under, member });
  const nc = await connected(credential, member);
  t.after(() => nc.close());
  return nc;
}

async function storedOn(stream, subject) {
  const jsm = await jetstreamManager(admin);
  return jsm.streams.getMessage(stream, { last_by_subj: subject }).then((message) => message?.string() ?? null, () => null);
}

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
  for (const [, subject] of subjects) critics.publish(subject, JSON.stringify({ kind: 'post', to: critic.toString(), text: 'forged' }));
  await critics.flush();
  for (const [stream, subject] of subjects) assert.equal(await storedOn(stream, subject), null, subject);
});

test("A2 a member's credential reads no record of a message it is neither party to nor granted, by a get or a listing", async (t) => {
  const address = { to: critic, id: BoardId.fresh(systemClock), from: builder };
  await (await jetstreamManager(admin)).jetstream().publish(SUBJECTS.post(address), JSON.stringify({ text: 'between the builder and the critic' }));
  const outsiders = await jetstreamManager(await asMember(t, outsider), { checkAPI: false });
  await assert.rejects(outsiders.direct.getMessage(STREAM, { last_by_subj: SUBJECTS.post(address) }));
  await assert.rejects(outsiders.consumers.add(STREAM, { filter_subject: SUBJECTS.postsTo(critic), deliver_subject: `${SUBJECTS.inboxPrefix(outsider)}.listing` }));
});

test('A58 the server lets a member list an inbox it is granted, and refuses one it is not', async (t) => {
  const js = (await jetstreamManager(admin)).jetstream();
  const [granted, ungranted] = [critic, builder].map((to) => ({ to, id: BoardId.fresh(systemClock), from: MemberId.parse(MEMBERS.orchestrator) }));
  for (const address of [granted, ungranted]) {
    await js.publish(SUBJECTS.post(address), '{}');
    await js.publish(SUBJECTS.fact('delivered', address), '{}');
  }
  const inboxOf = { members: { ...GRANTS.members, [MEMBERS.outsider]: { address: [MEMBERS.critic], inbox: [MEMBERS.critic] } } };
  const outsiders = await jetstreamManager(await asMember(t, outsider, grantsFrom(inboxOf)), { checkAPI: false });
  const listed = async (stream, filter) => {
    const name = SUBJECTS.views(outsider)[0];
    const { config } = await outsiders.consumers.add(stream, { name, filter_subject: filter, deliver_subject: `${SUBJECTS.inboxPrefix(outsider)}.listing`, ack_policy: 'none' });
    await outsiders.consumers.delete(stream, name);
    return config.filter_subject;
  };
  const unreadIn = (member) => `$KV.unread.${SUBJECTS.unreadOf(member)}`;
  for (const [stream, filter] of [[STREAM, SUBJECTS.postsTo(critic)], ['KV_unread', unreadIn(critic)]]) assert.equal(await listed(stream, filter), filter);
  for (const subject of [SUBJECTS.post(granted), SUBJECTS.fact('delivered', granted)]) assert.equal((await outsiders.direct.getMessage(STREAM, { last_by_subj: subject })).string(), '{}');
  for (const [stream, filter] of [[STREAM, SUBJECTS.postsTo(builder)], [STREAM, SUBJECTS.factsTo(builder)], ['KV_unread', unreadIn(builder)]]) await assert.rejects(listed(stream, filter), filter);
  for (const subject of [SUBJECTS.post(ungranted), SUBJECTS.fact('delivered', ungranted)]) await assert.rejects(outsiders.direct.getMessage(STREAM, { last_by_subj: subject }), subject);
});

test("a member's credential makes no consumer under another member's listener or view name, on any filter it may read", async (t) => {
  const builders = await jetstreamManager(await asMember(t, builder), { checkAPI: false });
  const ownFilter = SUBJECTS.postsFrom(builder);
  for (const name of [SUBJECTS.listener(critic), ...SUBJECTS.views(critic)]) {
    await assert.rejects(builders.consumers.add(STREAM, { name, filter_subject: ownFilter, ack_policy: 'explicit' }), name);
    await assert.rejects((await jetstreamManager(admin)).consumers.info(STREAM, name), name);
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
  for (const [stream, subject] of theirs) await assert.rejects(builders.direct.getMessage(stream, { last_by_subj: subject }), subject);
});

test("a member's credential writes a request only to its own named slots, so the server bounds how many it has waiting", async (t) => {
  const builders = await asMember(t, builder);
  const unnamed = ['zzz', '500', String(SLOTS)].map((slot) => SUBJECTS.request(builder, slot));
  for (const subject of unnamed) builders.publish(subject, '{}');
  await builders.flush();
  for (const subject of unnamed) assert.equal(await storedOn(REQUESTS, subject), null, subject);
});

test("a member's credential writes no other member's record, and reads no bucket message by sequence", async (t) => {
  const builders = await asMember(t, builder);
  const theirs = `$KV.presence.${SUBJECTS.memberKey(critic)}`;
  builders.publish(theirs, '{}');
  await builders.flush();
  assert.equal(await storedOn('KV_presence', theirs), null);
  const managed = await jetstreamManager(builders, { checkAPI: false });
  await assert.rejects(managed.streams.getMessage('KV_presence', { seq: 1 }));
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
  for (const [, subject] of theirs) builders.publish(subject, 'forged');
  const removal = headers();
  removal.set('KV-Operation', 'PURGE');
  for (const [, subject] of theirs) builders.publish(subject, '', { headers: removal });
  await builders.flush();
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
      (error) => `refused: ${String(error.message).replaceAll(String(id), '<id>')}`,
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
  await assert.rejects(builders.direct.getMessage(REQUESTS, { last_by_subj: othersSlot }), othersSlot);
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
  const othersAdmin = await jetstreamManager(await connected(other.server.admin), { checkAPI: false });
  t.after(() => othersAdmin.nc.close());
  const address = { to: critic, id: BoardId.parse(posted.id), from: builder };
  assert.equal(await othersAdmin.streams.getMessage(STREAM, { last_by_subj: SUBJECTS.post(address) }).catch(() => null), null);
});
