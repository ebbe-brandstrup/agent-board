import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { factFilters, forwarderPermissions, installationPermissions, mayPostUnder, permissionsFor, postFilters } from '../src/nats/permissions.mjs';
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

test('a member granted to address anyone, a prefix that covers no one yet included, is one that may post, as its credential tells', () => {
  const told = grantsFrom({ members: { owner: { address: ['later/*'] }, 'run/builder': { address: ['owner'] }, 'run/watcher': { read: ['owner'] } } });
  assert.deepEqual(['owner', 'run/builder', 'run/watcher'].map((id) => MemberId.parse(id)).map((member) => mayPostUnder(permissionsFor(told, member), member)), [true, true, false]);
});

test('a member that may post still reads as one that may where its credential also lists what is posted to it', () => {
  const { pub } = permissionsFor(grants, builder);
  const ownInbox = [SUBJECTS.postsTo(builder), SUBJECTS.factsTo(builder)].map((filter) => `$JS.API.CONSUMER.CREATE.BOARD.${SUBJECTS.views(builder)[0]}.${filter}`);
  assert.equal(mayPostUnder({ pub: { allow: [...pub.allow, ...ownInbox] } }, builder), true);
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

test("a reader that may post lists the posts of each member it may read, and no facts, so the history's listings add nothing to its credential", () => {
  const many = Array.from({ length: 40 }, (_, index) => `run/member-${index}`);
  const wide = grantsFrom({ members: { 'run/reader': { read: many, address: [many[0]] }, ...Object.fromEntries(many.map((id) => [id, { address: many }])) } });
  const reader = MemberId.parse('run/reader');
  const allow = permissionsFor(wide, reader).pub.allow;
  const listings = (filter) => SUBJECTS.views(reader).map((view) => `$JS.API.CONSUMER.CREATE.BOARD.${view}.${filter}`);
  assert.deepEqual(allow.filter((subject) => subject.endsWith('.run.member-7')), ['$JS.API.DIRECT.GET.BOARD.board.post.*.*.run.member-7', '$JS.API.DIRECT.GET.BOARD.board.fact.*.*.*.run.member-7', ...listings('board.post.*.*.run.member-7')]);
  assert.deepEqual(allow.filter((subject) => /^\$JS\.API\.CONSUMER\.CREATE\.BOARD\.view-.*\.board\.(fact\.|post\.run\/reader\.)/.test(subject)), []);
});

test("a member's listener is the one consumer named for it, on the posts to it, and replies reach it under its own prefix alone", () => {
  const { pub, sub } = permissionsFor(grants, critic);
  const listener = SUBJECTS.listener(critic);
  const pulls = pub.allow.filter((subject) => subject.includes('MSG.NEXT') || subject.startsWith('$JS.ACK'));
  assert.deepEqual(pulls, [`$JS.API.CONSUMER.MSG.NEXT.BOARD.${listener}`, `$JS.ACK.BOARD.${listener}.>`]);
  assert.ok(pub.allow.includes(`$JS.API.CONSUMER.CREATE.BOARD.${listener}.board.post.run/critic.>`));
  assert.deepEqual(sub.allow, ['_INBOX.run.critic.=.>']);
});

test("the forwarder writes and reads every member's list", () => {
  const forwarder = forwarderPermissions().pub.allow;
  for (const subject of ['$KV.addressable.>', '$JS.API.STREAM.MSG.GET.KV_addressable']) assert.ok(forwarder.includes(subject), subject);
});

test("the forwarder writes the board and removes requests, and the installation's doors touch only the record of issued keys", () => {
  const forwarder = forwarderPermissions().pub.allow;
  assert.ok(forwarder.includes('board.>') && forwarder.includes('$JS.API.STREAM.MSG.DELETE.REQUESTS'));
  assert.ok(!forwarder.some((subject) => subject.startsWith('req.') || subject.includes('$KV.unread') || subject.includes('STREAM.CREATE')));
  assert.ok(installationPermissions().pub.allow.every((subject) => subject.includes('issued')));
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

test("a member reads and lists its own entries of threads and which posts to it and from it a thread holds, and of no other member's", () => {
  const named = allowedOf(critic).filter((subject) => /\.THREADS\b|board\.thread\./.test(subject));
  const views = SUBJECTS.views(critic);
  const [toIt, fromIt] = SUBJECTS.ofMemberInThread('*', critic);
  assert.deepEqual(new Set(named), new Set([
    '$JS.API.DIRECT.GET.THREADS.thread.run/critic.>',
    ...views.flatMap((view) => [
      `$JS.API.CONSUMER.CREATE.THREADS.${view}.thread.run/critic.>`, `$JS.API.CONSUMER.INFO.THREADS.${view}`, `$JS.API.CONSUMER.DELETE.THREADS.${view}`,
      ...[toIt, fromIt].map((filter) => `$JS.API.CONSUMER.CREATE.BOARD.${view}.${filter}`),
    ]),
  ]));
});

test('a forwarder publishes entries of threads, reads them and removes older ones, and no member writes any', () => {
  const { pub: { allow } } = forwarderPermissions();
  for (const needed of ['thread.>', '$JS.API.DIRECT.GET.THREADS', '$JS.API.DIRECT.GET.THREADS.>', '$JS.API.STREAM.MSG.DELETE.THREADS']) assert.ok(allow.includes(needed), needed);
  for (const member of [builder, critic, outsider]) assert.ok(!allowedOf(member).some((subject) => subject.startsWith('thread.')), member.toString());
});
