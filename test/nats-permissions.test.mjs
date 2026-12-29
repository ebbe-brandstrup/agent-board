import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { createAccount } from '@nats-io/nkeys';
import { BoardId } from '../src/ids.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { credentialFrom, mintCredential } from '../src/nats/credential.mjs';
import { factFilters, forwarderPermissions, inboxFilters, installationPermissions, mayPostUnder, mayShowUnder, permissionsFor, postFilters, postFiltersUnder, threadIndexFilters } from '../src/nats/permissions.mjs';
import { SLOTS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const grants = grantsFrom({
  members: {
    'run/builder': { address: ['run/critic', 'run/orchestrator', 'studio/agent-board/critic'] },
    'run/critic': { address: ['run/builder'], read: ['run/builder'] },
    'run/orchestrator': { address: ['run/builder'] },
    'run/outsider': {},
    'studio/agent-board/critic': {},
  },
});
const [builder, critic, outsider, stranger] = ['run/builder', 'run/critic', 'run/outsider', 'run/stranger'].map((id) => MemberId.parse(id));
const allowedOf = (member) => permissionsFor(grants, member).pub.allow;

test("a member writes nothing of the board's: only requests to its own slots, each named, and its own keys", () => {
  const written = allowedOf(critic).filter((subject) => !subject.startsWith('$JS.'));
  const slots = Array.from({ length: SLOTS }, (_, slot) => SUBJECTS.request(MemberId.parse('run/critic'), slot));
  assert.deepEqual(written, [...slots, '$KV.presence.run.critic', '$KV.wakes.run.critic', '$KV.turns.run.critic', '$KV.unread.run/critic.>']);
  assert.ok(!allowedOf(builder).some((subject) => subject.startsWith('board.')));
});

test('a member reads only the records of messages to it, from it, and from whom it is granted, one filter for each sender whoever its messages are to', () => {
  assert.deepEqual(postFilters(permissionsFor(grants, critic)), ['board.post.run/critic.>', 'board.post.*.*.run.builder', 'board.post.*.*.run.critic']);
  assert.deepEqual(factFilters(permissionsFor(grants, critic)), ['board.fact.*.run/critic.>', 'board.fact.*.*.*.run.builder', 'board.fact.*.*.*.run.critic']);
  assert.deepEqual(postFilters(permissionsFor(grants, builder)), ['board.post.run/builder.>', 'board.post.*.*.run.builder']);
  const gets = allowedOf(critic).filter((subject) => subject.startsWith('$JS.API.DIRECT.GET.BOARD.'));
  assert.ok(gets.includes('$JS.API.DIRECT.GET.BOARD.board.refused.run.critic.=.>'), gets.join(' '));
  assert.ok(!gets.some((subject) => subject.endsWith('run.orchestrator') || subject.includes('board.id.') || subject.includes('board.known.')), gets.join(' '));
});

test("A36: a member granted a prefix has the same credential whoever is under it, so a member defined later needs no new one", () => {
  const owner = MemberId.parse('owner');
  const under = (...ids) => permissionsFor(grantsFrom({ members: { owner: { address: ['run/*'] }, ...Object.fromEntries(ids.map((id) => [id, {}])) } }), owner);
  assert.deepEqual(under('run/a', 'run/a/b/c'), under());
  assert.ok(postFilters(under()).includes('board.post.*.*.owner'));
});

test("a member's credential reads the list published for it, and no other member's", () => {
  assert.deepEqual(allowedOf(critic).filter((subject) => subject.includes('addressable')), ['$JS.API.DIRECT.GET.KV_addressable.$KV.addressable.run.critic']);
});

test('a member looks up any retirement and writes none', () => {
  assert.deepEqual(allowedOf(critic).filter((subject) => subject.includes('retired')), ['$JS.API.DIRECT.GET.KV_retired.>']);
});

test('a member granted to address anyone, a prefix that covers no one yet included, is one that may post, as its credential tells', () => {
  const told = grantsFrom({ members: { owner: { address: ['later/*'] }, 'run/builder': { address: ['owner'] }, 'run/watcher': { read: ['owner'] } } });
  assert.deepEqual(['owner', 'run/builder', 'run/watcher'].map((id) => MemberId.parse(id)).map((member) => mayPostUnder(permissionsFor(told, member), member)), [true, true, false]);
});

test("a member that posts to nobody gets the board's first record, which names the board its records are of, and one that posts does not", () => {
  const toldWhichBoard = (member) => allowedOf(member).filter((subject) => subject.includes('board.form'));
  assert.deepEqual([outsider, critic].map(toldWhichBoard), [['$JS.API.DIRECT.GET.BOARD.board.form'], []]);
});

test('a poster that lists its own inbox is still read as one that may post', () => {
  const permissions = permissionsFor(grants, builder);
  assert.deepEqual(viewsListing(permissions, 'BOARD', SUBJECTS.postsTo(builder)), SUBJECTS.views(builder));
  assert.equal(mayPostUnder(permissions, builder), true);
});

const inboxGrants = grantsFrom({
  members: {
    'run/lead': { address: ['run/builder'], inbox: ['run/builder'] },
    'run/auditor': { inbox: ['run/builder'] },
    'run/builder': { address: ['run/lead'] },
    'run/critic': { address: ['run/builder'] },
  },
});
const [lead, auditor] = ['run/lead', 'run/auditor'].map((id) => MemberId.parse(id));
const BUILDERS_INBOX = { posts: 'board.post.run/builder.>', unread: '$KV.unread.run/builder.>' };
const FACTS_OF_IT = 'board.fact.*.run/builder.>';

/** The names of the consumers a credential lists `filter` in `stream` under. */
function viewsListing({ pub }, stream, filter) {
  const start = `$JS.API.CONSUMER.CREATE.${stream}.view-`;
  return pub.allow.filter((subject) => subject.startsWith(start) && subject.endsWith(`.${filter}`)).map((subject) => subject.split('.')[5]);
}

test("A58 an inbox grant lets a member get and list one member's messages, list its unread entries and get its facts, and nothing of another's", () => {
  const permissions = permissionsFor(inboxGrants, lead);
  const { posts, unread } = BUILDERS_INBOX;
  const named = permissions.pub.allow.filter((subject) => /run[/.](builder|critic|auditor)\b/.test(subject));
  assert.deepEqual(new Set(named), new Set([
    `$JS.API.DIRECT.GET.BOARD.${posts}`,
    `$JS.API.DIRECT.GET.BOARD.${FACTS_OF_IT}`,
    ...SUBJECTS.views(lead).flatMap((view) => [`$JS.API.CONSUMER.CREATE.BOARD.${view}.${posts}`, `$JS.API.CONSUMER.CREATE.KV_unread.${view}.${unread}`]),
  ]));
});

test('A58 a member granted an inbox that posts to nobody lists the facts of it too, so its records hold them', () => {
  const permissions = permissionsFor(inboxGrants, auditor);
  assert.ok(postFilters(permissions).includes(BUILDERS_INBOX.posts) && factFilters(permissions).includes(FACTS_OF_IT));
  for (const filter of [...postFilters(permissions), ...factFilters(permissions)]) assert.deepEqual(viewsListing(permissions, 'BOARD', filter), SUBJECTS.views(auditor), filter);
});

test("the posts a forwarder looks for a member's message under are those its credential may get, an inbox it is granted among them and its own first", () => {
  const expected = ['board.post.run/lead.>', 'board.post.run/builder.>', 'board.post.*.*.run.lead'];
  assert.deepEqual(postFiltersUnder(inboxGrants, lead), expected);
  assert.deepEqual(postFilters(permissionsFor(inboxGrants, lead)), expected);
});

test("a credential's inbox filters are those of its member's own inbox and of each it is granted, and none of another's", () => {
  const permissions = permissionsFor(inboxGrants, lead);
  assert.deepEqual(inboxFilters(permissions, lead, builder), BUILDERS_INBOX);
  assert.deepEqual(inboxFilters(permissions, lead, lead), { posts: 'board.post.run/lead.>', unread: '$KV.unread.run/lead.>' });
  assert.equal(inboxFilters(permissions, lead, critic), undefined);
});

test("a credential that lacks any of an inbox's permissions, a listing under one of its reader's views among them, carries no filters of it, the member's own included", () => {
  const { pub } = permissionsFor(inboxGrants, lead);
  const without = (dropped) => ({ pub: { allow: pub.allow.filter((subject) => !dropped(subject)) } });
  const listsUnder = SUBJECTS.views(lead).flatMap((view) => ['BOARD', 'KV_unread'].map((stream) => (subject) => subject.startsWith(`$JS.API.CONSUMER.CREATE.${stream}.${view}.`)));
  const gets = (kind) => (subject) => subject.startsWith(`$JS.API.DIRECT.GET.BOARD.board.${kind}.`);
  for (const dropped of [...listsUnder, gets('post'), gets('fact')]) {
    assert.deepEqual([lead, builder].map((whose) => inboxFilters(without(dropped), lead, whose)), [undefined, undefined]);
  }
});

test('A58 a coordinator of a 28-character id with 200 agents of 47-character ids, read and inbox both, has a credential the issuer mints', async () => {
  const coordinator = 'studio/agent-board/run7/lead';
  const agents = Array.from({ length: 200 }, (_, index) => `studio/agent-board/run7/builder-of-the-part-${String(index).padStart(3, '0')}`);
  const wide = grantsFrom({ members: { [coordinator]: { address: agents, read: agents, inbox: agents }, ...Object.fromEntries(agents.map((id) => [id, { address: [coordinator] }])) } });
  const account = createAccount();
  const { credential } = await mintCredential({ account: account.getPublicKey(), signingSeed: new TextDecoder().decode(account.getSeed()), grants: wide, member: MemberId.parse(coordinator) });
  const { permissions } = await credentialFrom(credential, { account: account.getPublicKey() });
  assert.deepEqual([coordinator.length, agents[0].length], [28, 47]);
  const [reader, first, last] = [coordinator, agents[0], agents.at(-1)].map((id) => MemberId.parse(id));
  assert.deepEqual([first, last].map((whose) => inboxFilters(permissions, reader, whose)?.posts), [first, last].map(SUBJECTS.postsTo));
});

test("a member lists its own record, wake record and turn record through the buckets' leaders, under each of its views, and no other member's", () => {
  const listings = (member) => allowedOf(member).map((subject) => /^\$JS\.API\.CONSUMER\.CREATE\.(KV_(?:presence|wakes|turns))\.([^.]+)\.(.+)$/.exec(subject)).filter(Boolean).map(([, stream, view, filter]) => `${stream} ${view} ${filter}`);
  const views = SUBJECTS.views(critic);
  const expected = [['KV_presence', '$KV.presence.run.critic'], ['KV_wakes', '$KV.wakes.run.critic'], ['KV_turns', '$KV.turns.run.critic']].flatMap(([stream, key]) => views.map((view) => `${stream} ${view} ${key}`));
  assert.deepEqual(listings(critic), expected);
});

test("a member is given no stream's information, no get by anything but subject, and no message by sequence, so it learns nothing beyond its grants", () => {
  for (const member of [builder, critic, outsider]) {
    const allow = allowedOf(member);
    assert.deepEqual(allow.filter((subject) => /STREAM\.|CONSUMER\.(LIST|NAMES)|\$JS\.API\.INFO/.test(subject)), [], member.toString());
    assert.ok(!allow.includes('$JS.API.DIRECT.GET.BOARD') && !allow.includes('$JS.API.DIRECT.GET.REQUESTS'), member.toString());
  }
});

test("every consumer a member's permissions let it make, ask about, remove or pull from is named for that member alone", () => {
  const ownNames = (member) => [SUBJECTS.listener(member), ...SUBJECTS.views(member)];
  for (const member of [builder, critic, outsider]) {
    const named = allowedOf(member).filter((subject) => subject.startsWith('$JS.API.CONSUMER.')).map((subject) => /^\$JS\.API\.CONSUMER\.(?:MSG\.NEXT|[A-Z]+)\.[^.]+\.([^.]+)/.exec(subject)?.[1]);
    assert.ok(named.length > 0);
    assert.deepEqual(named.filter((name) => !ownNames(member).includes(name)), [], member.toString());
  }
  assert.deepEqual(SUBJECTS.views(critic).filter((name) => ownNames(builder).includes(name)), []);
});

test("a reader's permissions grow with the members it may read, not with whom they address", () => {
  const many = Array.from({ length: 40 }, (_, index) => `run/member-${index}`);
  const wide = grantsFrom({ members: { 'run/reader': { read: many }, ...Object.fromEntries(many.map((id) => [id, { address: many }])) } });
  const filters = permissionsFor(wide, MemberId.parse('run/reader')).pub.allow.filter((subject) => subject.endsWith('.run.member-7'));
  const listings = (filter) => SUBJECTS.views(MemberId.parse('run/reader')).map((view) => `$JS.API.CONSUMER.CREATE.BOARD.${view}.${filter}`);
  assert.deepEqual(filters, ['$JS.API.DIRECT.GET.BOARD.board.post.*.*.run.member-7', '$JS.API.DIRECT.GET.BOARD.board.fact.*.*.*.run.member-7', ...listings('board.post.*.*.run.member-7'), ...listings('board.fact.*.*.*.run.member-7')]);
});

test("a reader that may post lists the posts to it and those of each member it may read, and no facts, so the history's listings of facts add nothing to its credential", () => {
  const many = Array.from({ length: 40 }, (_, index) => `run/member-${index}`);
  const wide = grantsFrom({ members: { 'run/reader': { read: many, address: [many[0]] }, ...Object.fromEntries(many.map((id) => [id, { address: many }])) } });
  const reader = MemberId.parse('run/reader');
  const allow = permissionsFor(wide, reader).pub.allow;
  const listings = (filter) => SUBJECTS.views(reader).map((view) => `$JS.API.CONSUMER.CREATE.BOARD.${view}.${filter}`);
  assert.deepEqual(allow.filter((subject) => subject.endsWith('.run.member-7')), ['$JS.API.DIRECT.GET.BOARD.board.post.*.*.run.member-7', '$JS.API.DIRECT.GET.BOARD.board.fact.*.*.*.run.member-7', ...listings('board.post.*.*.run.member-7')]);
  assert.deepEqual(allow.filter((subject) => /^\$JS\.API\.CONSUMER\.CREATE\.BOARD\.view-.*\.board\.(fact\.|post\.run\/reader\.)/.test(subject)), listings('board.post.run/reader.>'));
});

test("a member's listener is the one consumer named for it, on the posts to it, and replies reach it under its own prefix alone", () => {
  const { pub, sub } = permissionsFor(grants, critic);
  const listener = SUBJECTS.listener(critic);
  const pulls = pub.allow.filter((subject) => subject.includes('MSG.NEXT') || subject.startsWith('$JS.ACK'));
  assert.deepEqual(pulls, [`$JS.API.CONSUMER.MSG.NEXT.BOARD.${listener}`, `$JS.ACK.BOARD.${listener}.>`]);
  assert.ok(pub.allow.includes(`$JS.API.CONSUMER.CREATE.BOARD.${listener}.board.post.run/critic.>`));
  assert.deepEqual(sub.allow, ['_INBOX.run.critic.=.>']);
});

test("the forwarder writes and reads every member's list and every retirement", () => {
  const forwarder = forwarderPermissions().pub.allow;
  for (const subject of ['$KV.addressable.>', '$JS.API.STREAM.MSG.GET.KV_addressable', '$KV.retired.>', '$JS.API.STREAM.MSG.GET.KV_retired']) assert.ok(forwarder.includes(subject), subject);
});

test("the forwarder writes the board and removes requests, and the installation's doors touch only the record of issued keys", () => {
  const forwarder = forwarderPermissions().pub.allow;
  assert.ok(forwarder.includes('board.>') && forwarder.includes('$JS.API.STREAM.MSG.DELETE.REQUESTS'));
  assert.ok(!forwarder.some((subject) => subject.startsWith('req.') || subject.includes('STREAM.CREATE')));
  assert.ok(installationPermissions().pub.allow.every((subject) => subject.includes('issued')));
});

test("the forwarder removes unread entries, and writes no other key of a member's", () => {
  const written = forwarderPermissions().pub.allow.filter((subject) => subject.startsWith('$KV.'));
  assert.deepEqual(new Set(written), new Set(['$KV.forwarders.>', '$KV.addressable.>', '$KV.retired.>', '$KV.unread.>']));
});

test('the forwarder lists unread entries, and makes a consumer on nothing else', () => {
  const ofConsumers = forwarderPermissions().pub.allow.filter((subject) => subject.includes('.CONSUMER.'));
  assert.deepEqual(new Set(ofConsumers), new Set(['$JS.API.CONSUMER.CREATE.KV_unread', '$JS.API.CONSUMER.INFO.KV_unread.*', '$JS.API.CONSUMER.DELETE.KV_unread.*']));
});

test('the forwarder may read which members were issued credentials, and write nothing there', () => {
  const forwarder = forwarderPermissions().pub.allow;
  assert.ok(forwarder.includes('$JS.API.STREAM.MSG.GET.KV_issued'));
  assert.ok(!forwarder.some((subject) => subject.startsWith('$KV.issued')));
});

test('a member the grants do not define is refused as not-granted', () => {
  assert.throws(() => permissionsFor(grants, stranger), (error) => error instanceof BoardRefusal && error.code === 'not-granted');
});

test('a member that posts nothing may list, under each of its views, every filter of posts and facts it may get by subject, and only those', () => {
  const watching = grantsFrom({ members: { ...Object.fromEntries([...grants.members.keys()].map((id) => [id, {}])), 'run/builder': { address: ['run/critic', 'studio/agent-board/critic'] }, 'run/critic': { address: ['run/builder'] }, 'run/watcher': { read: ['run/builder', 'run/critic'] } } });
  const watcher = MemberId.parse('run/watcher');
  const permissions = permissionsFor(watching, watcher);
  const filters = [...postFilters(permissions), ...factFilters(permissions)];
  assert.deepEqual(factFilters(permissions), ['board.fact.*.run/watcher.>', 'board.fact.*.*.*.run.builder', 'board.fact.*.*.*.run.critic', 'board.fact.*.*.*.run.watcher']);
  const listed = permissions.pub.allow.filter((subject) => /^\$JS\.API\.CONSUMER\.CREATE\.BOARD\.view-/.test(subject)).map((subject) => subject.split('.').slice(6).join('.')).filter((filter) => /^board\.(post|fact)\./.test(filter));
  assert.deepEqual([...new Set(listed)].sort(), [...filters].sort());
  for (const filter of filters) assert.equal(listed.filter((one) => one === filter).length, SUBJECTS.views(watcher).length, filter);
});

test("A70, A72: a member reads and lists its own entries of threads, the followed marker, and the directional thread indexes its grants admit, and never thread.=.grants", () => {
  const named = allowedOf(critic).filter((subject) => /\.THREADS\b|board\.thread\./.test(subject));
  const views = SUBJECTS.views(critic);
  const indexes = [
    SUBJECTS.toMemberInThread('*', critic),
    SUBJECTS.fromMemberInThread('*', builder),
    SUBJECTS.fromMemberInThread('*', critic),
  ];
  assert.deepEqual(new Set(named), new Set([
    '$JS.API.DIRECT.GET.THREADS.thread.run/critic.>',
    '$JS.API.DIRECT.GET.THREADS.thread.=',
    ...views.flatMap((view) => [
      `$JS.API.CONSUMER.CREATE.THREADS.${view}.thread.run/critic.>`, `$JS.API.CONSUMER.INFO.THREADS.${view}`, `$JS.API.CONSUMER.DELETE.THREADS.${view}`,
      ...indexes.map((filter) => `$JS.API.CONSUMER.CREATE.BOARD.${view}.${filter}`),
    ]),
  ]));
  assert.ok(!allowedOf(critic).some((subject) => subject.includes(SUBJECTS.threadsGrants)));
});

test('A70: mayShowUnder and threadIndexFilters match a credential’s directional read and inbox grants', () => {
  const owner = MemberId.parse('owner');
  const a = MemberId.parse('run/a');
  const b = MemberId.parse('run/b');
  const c = MemberId.parse('run/c');
  const mixed = grantsFrom({ members: { owner: { read: ['run/a'], inbox: ['run/b'] }, 'run/a': {}, 'run/b': {}, 'run/c': {} } });
  const perms = permissionsFor(mixed, owner);
  assert.equal(mayShowUnder(perms, { from: a, to: c }), true);
  assert.equal(mayShowUnder(perms, { from: c, to: b }), true);
  assert.equal(mayShowUnder(perms, { from: c, to: a }), false);
  assert.equal(mayShowUnder(perms, { from: b, to: c }), false);
  assert.equal(mayShowUnder(perms, undefined), false);
  const thread = BoardId.parse('01JDQ0000000000000000000A0');
  assert.deepEqual(new Set(threadIndexFilters(perms, thread)), new Set([
    SUBJECTS.toMemberInThread(thread, owner),
    SUBJECTS.toMemberInThread(thread, b),
    SUBJECTS.fromMemberInThread(thread, owner),
    SUBJECTS.fromMemberInThread(thread, a),
  ]));
  assert.deepEqual(new Set(threadIndexFilters(perms, thread, [a, c, a])), new Set([
    SUBJECTS.fromMemberInThread(thread, a),
  ]));
});

test('a forwarder publishes entries of threads, reads them and removes older ones, and no member writes any', () => {
  const { pub: { allow } } = forwarderPermissions();
  for (const needed of ['thread.>', '$JS.API.DIRECT.GET.THREADS', '$JS.API.DIRECT.GET.THREADS.>', '$JS.API.STREAM.MSG.DELETE.THREADS']) assert.ok(allow.includes(needed), needed);
  for (const member of [builder, critic, outsider]) assert.ok(!allowedOf(member).some((subject) => subject.startsWith('thread.')), member.toString());
});
