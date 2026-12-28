import { test } from './support/values/watchdog.mjs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { longestMemberId, MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';

const [critic, studio, run] = ['run/critic', 'studio/agent-board/critic', 'run'].map((id) => MemberId.parse(id));
const id = BoardId.parse('01ARYZ6S41TSV4RRFFQ69G5FAV');
const address = { to: studio, id, from: critic };
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("a message's post and facts live at its address", () => {
  assert.equal(SUBJECTS.post(address), 'board.post.studio/agent-board/critic.01ARYZ6S41TSV4RRFFQ69G5FAV.run.critic');
  assert.equal(SUBJECTS.fact('read', address), 'board.fact.read.studio/agent-board/critic.01ARYZ6S41TSV4RRFFQ69G5FAV.run.critic');
  assert.equal(SUBJECTS.id(id), `board.id.${id}`);
  assert.equal(SUBJECTS.address(address), 'studio/agent-board/critic.01ARYZ6S41TSV4RRFFQ69G5FAV.run.critic');
});

test('A9 a post subject reads back to its address, the longest member ids included', () => {
  const read = SUBJECTS.parsePost(SUBJECTS.post(address));
  assert.deepEqual([read.to.toString(), read.id.toString(), read.from.toString()], [studio.toString(), id.toString(), critic.toString()]);
  const longest = longestMemberId();
  const back = SUBJECTS.parsePost(SUBJECTS.post({ to: longest, id, from: longest }));
  assert.deepEqual([back.to.equals(longest), back.from.equals(longest)], [true, true]);
  assert.equal(SUBJECTS.parseAddress(`run/critic.${id}.run`).from.toString(), 'run');
});

test('a subject that is not an address of the board is refused as bad-record', () => {
  for (const subject of ['board.post.run/critic', 'board.fact.read.run.01ARYZ6S41TSV4RRFFQ69G5FAV.run', 'board.post.run.notanid.run', 'board.post.01ARYZ6S41TSV4RRFFQ69G5FAV.run', 'board.post.run.01ARYZ6S41TSV4RRFFQ69G5FAV', 'board.post.r$n.01ARYZ6S41TSV4RRFFQ69G5FAV.run', 'board.post.run.critic.01ARYZ6S41TSV4RRFFQ69G5FAV.run', 'board.post.run']) {
    assert.throws(() => SUBJECTS.parsePost(subject), refusedAs('bad-record'), subject);
  }
});

test("a member's requests go to slots named for the member by a fixed-length digest, whatever the length of its id", () => {
  const digestOf = (member) => createHash('sha256').update(member).digest('hex').slice(0, 40);
  assert.equal(SUBJECTS.request(critic, 7), `req.${digestOf('run/critic')}.7`);
  assert.equal(SUBJECTS.requestOwner(SUBJECTS.request(critic, 7)), digestOf('run/critic'));
  assert.equal(SUBJECTS.requestsOf(critic), `req.${digestOf('run/critic')}.*`);
  assert.equal(SUBJECTS.request(longestMemberId(), 127).length, SUBJECTS.request(critic, 127).length);
});

test('a refusal is kept under its requester and the name of the request it answers', () => {
  assert.equal(SUBJECTS.refused(critic, `${id}.json`), `board.refused.run.critic.=.${id}.json`);
  assert.equal(SUBJECTS.refusalsOf(critic), 'board.refused.run.critic.=.>');
});

test("a reader's filters take the records to one member, and one sender's to any recipient, and narrow to one id", () => {
  assert.equal(SUBJECTS.postsTo(run), 'board.post.run.>');
  assert.equal(SUBJECTS.factsTo(critic), 'board.fact.*.run/critic.>');
  assert.equal(SUBJECTS.postsFrom(critic), 'board.post.*.*.run.critic');
  assert.equal(SUBJECTS.factsFrom(critic), 'board.fact.*.*.*.run.critic');
  assert.equal(SUBJECTS.withId(SUBJECTS.postsTo(run), id), `board.post.run.${id}.>`);
  assert.equal(SUBJECTS.withId(SUBJECTS.postsFrom(critic), id), `board.post.*.${id}.run.critic`);
  assert.equal(SUBJECTS.withId(SUBJECTS.factsTo(critic), id), `board.fact.*.run/critic.${id}.>`);
  assert.equal(SUBJECTS.withId(SUBJECTS.factsFrom(critic), id), `board.fact.*.*.${id}.run.critic`);
});

test("a member's keys: its own key, its unread entries, and the keys issued to it", () => {
  assert.equal(SUBJECTS.memberKey(studio), 'studio.agent-board.critic');
  assert.equal(SUBJECTS.unreadOf(critic), 'run/critic.>');
  assert.equal(SUBJECTS.issued(critic, 'UABC'), 'run.critic.=.UABC');
  assert.equal(SUBJECTS.issuedTo(critic), 'run.critic.=.*');
  assert.equal(SUBJECTS.inboxPrefix(critic), '_INBOX.run.critic.=');
});

test("a member's listener is named by the member alone, so every credential of the member names the same one", () => {
  assert.equal(SUBJECTS.listener(critic), SUBJECTS.listener(MemberId.parse('run/critic')));
  assert.notEqual(SUBJECTS.listener(critic), SUBJECTS.listener(studio));
  assert.match(SUBJECTS.listener(critic), /^listener-[0-9a-f]{40}$/);
});

test('a key of the issued bucket reads back as the member it was issued to, whatever its user key', () => {
  for (const text of ['run/critic', 'studio/agent-board/critic']) {
    const member = MemberId.parse(text);
    assert.equal(SUBJECTS.issuedMember(SUBJECTS.issued(member, 'UABCDEF')).toString(), text);
  }
});

test("the key that names whose turn it is to revoke is read as no member's", () => {
  assert.equal(SUBJECTS.issuedMember(SUBJECTS.revoking), undefined);
});

test("a member's entries of threads are listed by the parts of their labels, and one thread's is found whatever its label", () => {
  const label = `open.unread.conversation.=.${'a'.repeat(32)}.7.${id}`;
  const subject = SUBJECTS.threadEntry(critic, label);
  assert.equal(subject, `thread.run/critic.${label}`);
  assert.deepEqual([SUBJECTS.memberIn(subject), SUBJECTS.labelIn(subject)], ['run/critic', label]);
  assert.equal(SUBJECTS.threadEntriesOf(critic), 'thread.run/critic.>');
  assert.equal(SUBJECTS.threadEntryOf(critic, id), `thread.run/critic.*.*.*.*.*.*.${id}`);
  assert.equal(SUBJECTS.entriesOfThread(id), `thread.*.*.*.*.*.*.*.${id}`);
  assert.equal(SUBJECTS.threadEntriesListed(critic, { state: 'open', kind: 'aside', project: '=' }), 'thread.run/critic.open.*.aside.=.*.*.*');
});

test('how far threads are published is kept where no member can have an entry', () => {
  assert.equal(SUBJECTS.threadsFollowed, 'thread.=');
  assert.throws(() => MemberId.parse('='), refusedAs('bad-member'));
});

test("a post's threads and a thread's posts are each one filter of the index the forwarder keeps, whose subjects name the thread", () => {
  const subject = SUBJECTS.inThread(id, address);
  assert.equal(SUBJECTS.threadsOfPost(id), `board.thread.*.${id}.*.*`);
  assert.equal(SUBJECTS.postsEverIn(id), `board.thread.${id}.>`);
  assert.equal(SUBJECTS.threadIn(subject).toString(), id.toString());
});
