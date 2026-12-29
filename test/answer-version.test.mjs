import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { ANSWER_VERSION, isUnderstood, versioned } from '../src/answer-version.mjs';
import { runCommand, runSingleCommand } from '../src/command.mjs';
import { answerOfFinish, answerOfPost, answerOfRead, answerOfReopen, submitPost, submitRead, TIME_LIMIT } from '../src/forwarder/submission.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { answerOfMembers, memberListOf, withStates } from '../src/member-list.mjs';
import { answerOfPresence, presenceOf, stateOf, withRetirement } from '../src/member-state.mjs';
import { READ, STATE } from '../src/receiver/commands.mjs';
import { factAnswer, FILED_BY, MEMBER_STATES, newFact, newPost, newRecurringFact, QUEUED_REASONS, VERIFIED_BY } from '../src/records.mjs';
import { answerOfListing, answerOfThread, listingGiven, threadShown, threadsShown, threadStandIn } from '../src/thread-answers.mjs';
import { listingAsked, pageOf, parseLabel, threadLabel } from '../src/thread-listing.mjs';
import { THREAD_KINDS, threadFor } from '../src/threads.mjs';
import { heldFacts, heldLog, unreadableMessage } from '../src/unreadable.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { alive, attached, record, text } from './support/values/member-records.mjs';
import { keptHeld } from './support/values/receiver/kept-reads.mjs';
import { asked, closed, doorAnswering, posting, readAsked, reading, request } from './support/values/submission-door.mjs';

const RAISE_IT = 'the form of an answer changed: where a reader written for the number before could be wrong, raise ANSWER_VERSION in src/answer-version.mjs, and write the new form here';
/** Each form as `formOf` writes it: a `?` marks a field that is not always there. */
const HELD = {
  version: 1,
  threads: 'means:object next?:text revision:text threads:list of object total?:object',
  'threads, unchanged': 'revision:text unchanged:boolean',
  'threads total': 'threads:number unread:number',
  'a thread': 'effort?:text filings:object finished:boolean first:text firstLine?:text id:text kind:text last:text lastFrom:text participants:list of object project?:text unread:number',
  'its filings': 'agent:number aside:number default:number unfiled:number',
  'a participant': 'effort?:text id:text project?:text retiredTo?:text role?:text since?:text state:text',
  thread: 'posts:list of object',
  show: 'at:text attachments?:list of text effort?:text fields?:object filedBy?:text from:text id:text kind:text project?:text recordedBy?:text replyTo?:text text:text thread:text to:text verifiedBy:text',
  'its facts, in a thread': 'answered?:text delivered?:text filed?:object read?:text returned?:object undeliverable?:object',
  filed: 'at:text by:text thread:text',
  returned: 'at:text means?:text successor:text',
  undeliverable: 'at:text means?:text since?:text state:text',
  members: 'means:object members:list of object',
  'a member': 'effort?:text files?:object id:text project?:text recorded?:boolean retiredTo?:text role?:text since?:text state:text',
  'its files': 'at:text seen:text',
  'the means of a listing': 'deaf?:text listening?:text offline?:text retired?:text working?:text',
  unreadable: 'id:text unreadable:text',
  post: 'id:text thread:text',
  'post, pending': 'id:text means:text pending:boolean',
  read: 'read:text', finish: 'finished:text', reopen: 'reopened:text',
  'post, waiting': 'id:text means:text queued:text why?:text',
  'read, waiting': 'means:text queued:text read:text why?:text',
  'finish, waiting': 'finished:text means:text queued:text why?:text',
  'reopen, waiting': 'means:text queued:text reopened:text why?:text',
  heartbeat: 'present:boolean until:text',
  'heartbeat, absent': 'means:text present:boolean',
  'heartbeat, retired': 'means:text present:boolean retiredTo:text until:text',
  'heartbeat, absent and retired': 'means:text present:boolean retiredTo:text',
  'a refusal': 'refused:text why:text',
  'a post refused unconfirmed': 'id:text refused:text why:text',
  values: {
    kind: 'aside conversation unfiled',
    state: 'deaf listening offline working',
    queued: 'no-forwarder unreachable',
    verifiedBy: 'credential grants-alone os-user recorded',
    filedBy: 'agent aside default unfiled',
  },
};

const [builder, critic, lead] = ['run/builder', 'run/critic', 'run/lead'].map((id) => MemberId.parse(id));
const [HEAD, LATER, ELSEWHERE, MOVE] = ['A', 'B', 'C', 'D'].map((letter) => BoardId.parse(`01JDQ0000000000000000000${letter}0`));
const AT = text(0);

/** What a command reaches where reaching anything fails the case. */
const REACHES_NOTHING = new Proxy({}, { get: (_, name) => assert.fail(`the command reached for ${String(name)}`) });

const postOf = (given) => newPost({ from: builder, to: critic, text: 'hello', verifiedBy: 'credential', at: AT, threadOf: () => HEAD, ...given });
/** A post with every field one can carry, and one with those every post has. */
const WHOLE_POST = postOf({ id: LATER, verifiedBy: 'recorded', recordedBy: critic, replyTo: HEAD, stamp: { project: 'agent-board', effort: 'threads' }, fields: { status: 'done' }, attachments: ['/in/plan.md'], filedBy: 'agent' });
const BARE_POST = postOf({ id: HEAD });
const factOf = (fact, given) => newFact({ fact, about: LATER, by: critic, at: AT, ...given });
const RETURNED = factOf('returned', { successor: lead });
const UNDELIVERABLE = factOf('undeliverable', { state: 'deaf', since: AT });
const movedTo = (thread, about) => newRecurringFact({ id: MOVE, number: 1, fact: 'filed', about, by: critic, at: AT, thread });
/** Every fact a message can have, by the key a board holds it under. */
const WHOLE_FACTS = Object.entries({ delivered: factOf('delivered'), read: factOf('read'), answered: factOf('answered'), returned: RETURNED, undeliverable: UNDELIVERABLE, 1: movedTo(HEAD, LATER) })
  .map(([key, fact]) => [key, () => fact]);

const heldAs = (id, post, facts = []) => ({ id, address: { from: builder, to: critic }, post, facts: () => heldFacts(facts), log: () => heldLog(facts) });
/** The thread's posts as the critic is shown them: one with all it can carry, one with the least, and one the board cannot read. */
const postsShown = () => threadShown(critic, HEAD, [heldAs(LATER, () => WHOLE_POST, WHOLE_FACTS), heldAs(HEAD, () => BARE_POST), heldAs(ELSEWHERE, () => { throw unreadableMessage(ELSEWHERE); })]);
const readable = () => postsShown().slice(0, 2);

/** The critic's list of the builder, with every field an entry gives, and with none; the builder is retired and in a state whose start is known, or neither. */
const listed = memberListOf(grantsFrom({ members: {
  'run/critic': { address: ['run/builder'], record: ['run/builder'] },
  'run/builder': { address: ['run/critic'], project: 'agent-board', effort: 'threads', role: 'builder', files: { at: '/in', seen: '/seen' } },
} }), critic);
const lookUps = { memberState: async () => stateOf(attached(), alive(10)), successorOf: async () => lead };
const barelyListed = memberListOf(grantsFrom({ members: { 'run/critic': { address: ['run/builder'] }, 'run/builder': {} } }), critic);
const bareLookUps = { memberState: async () => stateOf(undefined, alive(10)), successorOf: async () => undefined };

/** What the critic is answered for a listing asked for as `asked` of two threads of `posts`, the older one left out of what it gives. */
async function page(asked, posts, members) {
  const thread = threadFor(critic, { id: HEAD, records: posts });
  const labels = [[HEAD, 2], [ELSEWHERE, 1]].map(([id, place]) => parseLabel(threadLabel({ id, thread, place })));
  const listing = listingAsked(asked);
  const { given, next } = pageOf(labels, listing);
  const threads = given.filter(({ id }) => id === HEAD.toString()).map(() => thread);
  return answerOfListing(listingGiven({ threads: await threadsShown(critic, threads, members), revision: 'rev-1', next, labels, asked: listing }));
}

/** A thread about nothing, read and finished, with a blank head post so firstLine is omitted. */
const DONE_WITH = [postOf({ id: HEAD, text: '   \n\t ' }), factOf('read', { about: HEAD }), newRecurringFact({ id: MOVE, number: 1, fact: 'finished', about: HEAD, by: critic, at: AT })];
/** A page with another after it and a total, its thread about something and unread; the last page of a listing that counts nothing, its thread `DONE_WITH`; and a total alone, with no thread. */
const pages = () => Promise.all([
  page({ open: true, limit: 1 }, [postOf({ id: HEAD, stamp: { project: 'agent-board', effort: 'threads' } }), WHOLE_POST], { listed, lookUps }),
  page({}, DONE_WITH, { listed: barelyListed, lookUps: bareLookUps }),
  page({ open: true, limit: 0 }, [BARE_POST], { listed, lookUps }),
]);
const threadsListed = async () => (await pages()).flatMap(({ threads }) => threads);

const memberLists = async () => [answerOfMembers(await withStates(listed, lookUps)), answerOfMembers(await withStates(barelyListed, bareLookUps))];
const membersListed = async () => (await memberLists()).flatMap(({ members }) => members);
/** A member in each state, and a retired one. */
const EACH_STATE = [...MEMBER_STATES.map((state) => ({ state })), { state: 'deaf', retiredTo: lead }];
const retired = (presence) => withRetirement(answerOfPresence(presence), { member: critic, successor: lead });
const PRESENT = presenceOf(attached(), alive(10));
const ABSENT = presenceOf(record(), alive(10));

/** How a request waits where the board has no forwarder, and where it is lost once the request is written, as `submit` answers it. */
const waitsOf = (submit) => Promise.all([{ live: false }, { held: async () => { throw closed(); } }].map((options) => {
  const clock = boundedClock();
  return submit(doorAnswering({ clock, ...options }).door, clock);
}));
const markedAt = (door, clock) => submitRead(door, readAsked(), { kind: 'read' }, reading(clock));
const postWaits = () => waitsOf((door, clock) => submitPost(door, asked, request, posting(clock)));
const markWaits = () => waitsOf(markedAt);
/** What `submitRead` answers of a read or a word on a thread that the board holds. */
const recorded = () => markedAt(doorAnswering({ held: async () => true }).door, boundedClock());

/** What `board` prints for a refusal its board answers with, without the version. */
async function refusalPrinted(refusal) {
  const { value } = await runCommand(['post', '--from', 'run/builder', '--to', 'run/critic', 'hello'], { port: async () => { throw refusal; } });
  const { version: _, ...refused } = value;
  return refused;
}

/** The refusal of a post whose write failed, the board staying out of reach. */
async function unconfirmed() {
  const clock = boundedClock();
  const { door } = doorAnswering({ clock });
  door.write = async () => { throw closed(); };
  return submitPost(door, asked, request, posting(clock)).then(() => assert.fail('the post was settled'), (refusal) => refusal);
}

/** What makes each answer `HELD` holds the form of, in as many ways as show which of its fields are always there. */
const MADE = {
  threads: pages,
  'threads, unchanged': () => [answerOfListing({ unchanged: true, revision: 'rev-1' })],
  'threads total': async () => [(await pages())[0].total, (await page({ open: true }, DONE_WITH, { listed, lookUps })).total],
  'a thread': threadsListed,
  'its filings': async () => (await threadsListed()).map(({ filings }) => filings),
  'a participant': async () => (await threadsListed()).flatMap(({ participants }) => participants),
  thread: () => [answerOfThread(postsShown())],
  show: () => [WHOLE_POST, BARE_POST],
  'its facts, in a thread': () => readable().map(({ facts }) => facts),
  filed: () => [postsShown()[0].facts.filed],
  returned: () => [true, false].map((isOutcome) => factAnswer(RETURNED, { isOutcome })),
  undeliverable: () => [factAnswer(UNDELIVERABLE, { isOutcome: true }), factAnswer(factOf('undeliverable', { state: 'deaf' }), { isOutcome: false })],
  members: memberLists,
  'a member': membersListed,
  'its files': async () => [(await membersListed())[0].files],
  'the means of a listing': () => [EACH_STATE, []].flatMap((members) => [answerOfMembers(members), answerOfListing({ threads: [{ participants: members }] })]).map(({ means }) => means),
  unreadable: () => [postsShown()[2], threadStandIn(HEAD)],
  post: () => [WHOLE_POST, BARE_POST].map((held) => answerOfPost(held.id, { held })),
  'post, pending': () => [answerOfPost(LATER, { queued: TIME_LIMIT })],
  read: async () => [answerOfRead(LATER, await recorded())],
  finish: async () => [answerOfFinish(HEAD, await recorded())],
  reopen: async () => [answerOfReopen(HEAD, await recorded())],
  'post, waiting': async () => (await postWaits()).map((wait) => answerOfPost(LATER, wait)),
  'read, waiting': async () => (await markWaits()).map((marked) => answerOfRead(LATER, marked)),
  'finish, waiting': async () => (await markWaits()).map((marked) => answerOfFinish(HEAD, marked)),
  'reopen, waiting': async () => (await markWaits()).map((marked) => answerOfReopen(HEAD, marked)),
  heartbeat: () => [answerOfPresence(PRESENT)],
  'heartbeat, absent': () => [answerOfPresence(ABSENT)],
  'heartbeat, retired': () => [retired(PRESENT)],
  'heartbeat, absent and retired': () => [retired(ABSENT)],
  'a refusal': async () => [await refusalPrinted(closed())],
  'a post refused unconfirmed': async () => [await refusalPrinted(await unconfirmed())],
};

/** The form of an answer, from the ways it was made and as a reader finds it in their JSON: each field by name with its type, a `?` after one that some of them lack. */
function formOf(answers) {
  const read = answers.map((answer) => JSON.parse(JSON.stringify(answer)));
  const names = [...new Set(read.flatMap((answer) => Object.keys(answer)))].sort();
  return names.map((name) => {
    const having = read.filter((answer) => name in answer);
    return `${name}${having.length < read.length ? '?' : ''}:${typeOf(having.map((answer) => answer[name]))}`;
  }).join(' ');
}

/** The type of every one of `values`, or each of their types where they differ; a list's says what the lists hold. */
function typeOf(values) {
  const lists = values.filter(Array.isArray);
  const types = values.filter((value) => !Array.isArray(value)).map((value) => (value === null ? 'null' : typeof value).replace('string', 'text'));
  return [...new Set(types), ...(lists.length === 0 ? [] : [`list of ${typeOf(lists.flat()) || 'nothing'}`])].join(' or ');
}

const inOrder = (values) => [...new Set(values)].sort().join(' ');

/** The kind of a thread of posts filed as `marks` say, the first of them moved into it where `moved`. */
const kindOf = (marks, { moved = false } = {}) => threadFor(critic, { id: HEAD, records: [
  ...marks.map((filedBy, at) => postOf({ id: [HEAD, LATER][at], thread: HEAD, filedBy })), ...(moved ? [movedTo(HEAD, HEAD)] : []),
] }).kind;

/** Each closed set `HELD` holds the values of, as the source lists it and, where a core decides which of them it gives, as that core gives them. */
const SETS = {
  kind: () => [THREAD_KINDS, [kindOf(['agent']), kindOf(['unfiled']), kindOf(['aside']), kindOf(['unfiled', 'aside']), kindOf(['unfiled'], { moved: true })]],
  state: () => [MEMBER_STATES, [attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) }), attached(), record(), attached({ ended: text(5) })].map((each) => stateOf(each, alive(10)).state)],
  queued: async () => [QUEUED_REASONS, ...[await postWaits(), await markWaits()].map((waits) => waits.map(({ queued }) => queued))],
  verifiedBy: () => [VERIFIED_BY],
  filedBy: () => [FILED_BY],
};

test('V4: the version the held forms are written for is the one the board prints', () => {
  assert.equal(ANSWER_VERSION, HELD.version, RAISE_IT);
});

for (const [name, make] of Object.entries(MADE)) {
  test(`V4: the form of ${name} is the one its version stands for`, async () => {
    assert.equal(formOf(await make()), HELD[name], RAISE_IT);
  });
}

test('V4: a post in a thread has the form of the post alone, with its facts beside it', () => {
  assert.equal(formOf(readable()), formOf([WHOLE_POST, BARE_POST].map((post) => ({ ...post, facts: {} }))), RAISE_IT);
});

for (const [name, sets] of Object.entries(SETS)) {
  test(`V4: the values of ${name} are the ones the version stands for`, async () => {
    for (const values of await sets()) assert.equal(inOrder(values), HELD.values[name], RAISE_IT);
  });
}

test('V4: every form and every set of values held is made and compared', () => {
  const { version: _version, values, ...forms } = HELD;
  assert.deepEqual([Object.keys(MADE), Object.keys(SETS)], [Object.keys(forms), Object.keys(values)]);
});

test('V1: an answer, a refusal, a bad invocation and a contract each carry the version first, and a contract inside a refusal none of its own', async () => {
  const printed = {
    'an answer': await runCommand(['brief', '--as', 'run/critic'], REACHES_NOTHING),
    'a refusal': await runCommand(['keep'], { board: async () => ({}) }),
    'a bad invocation of a subcommand': await runCommand(['brief', '--loud'], REACHES_NOTHING),
    'a subcommand board does not have': await runCommand(['shout'], REACHES_NOTHING),
    "board's contract": await runCommand(['--help'], REACHES_NOTHING),
    "board's contract, for no arguments": await runCommand([], REACHES_NOTHING),
    "a subcommand's contract": await runCommand(['post', '--help'], REACHES_NOTHING),
    "a subcommand's contract, for no arguments": await runCommand(['post'], REACHES_NOTHING),
  };
  for (const [what, { value }] of Object.entries(printed)) assert.deepEqual(Object.entries(value)[0], ['version', 1], what);
  for (const what of ['a bad invocation of a subcommand', 'a subcommand board does not have']) assert.equal(Object.keys(printed[what].value.contract)[0], 'usage', what);
});

test('V1: each line a command prints before its last carries the version first', async () => {
  const lines = [];
  const board = async () => ({ forward: async ({ emit }) => { emit({ forwarding: 'the board' }); return { stopped: 'the board' }; } });
  const { value } = await runCommand(['forward', '--watch', '200'], { board, readStdin: async () => '', emit: (line) => lines.push(line) });
  assert.deepEqual([...lines, value].map((line) => Object.entries(line)), [[['version', 1], ['forwarding', 'the board']], [['version', 1], ['stopped', 'the board']]]);
});

test("V2: a door's answer, its contract and its refusal carry no version", async () => {
  const port = { recordLayer: async () => {}, memberState: async () => ({ state: 'working' }), successorOf: async () => undefined };
  const clock = virtualClock();
  const board = async () => ({ port, timing: { clock, leases: { turn: 1000 } } });
  const io = { env: {}, clock, board, port: async () => port, readStdin: async () => harnessEvent('claude', 'PreToolUse'), eventTime: async () => 0, harnessProcess: async () => undefined, keptReads: async () => keptHeld() };
  for (const [name, door, field] of [['board-read', READ, 'read'], ['board-state', STATE, 'state']]) {
    const answered = await runSingleCommand(name, door, ['--as', 'run/critic', '--harness', 'claude'], io);
    assert.ok(field in answered.value, `${name} answered ${JSON.stringify(answered)}`);
    for (const outcome of [answered, await runSingleCommand(name, door, ['--help'], io), await runSingleCommand(name, door, ['--loud'], io)]) {
      assert.deepEqual(['version' in outcome.value, /"version/.test(`${outcome.stdout}${outcome.stderr}`)], [false, false], `${name}: ${JSON.stringify(outcome)}`);
    }
  }
});

test("V1: the version is the board's own, first, whatever the value given calls its own", () => {
  assert.deepEqual(Object.entries(versioned({ said: true, version: 9 })), [['version', 1], ['said', true]]);
});

test('V5: an answer is understood where its version is the one this build was written for, whatever else it carries, and not with another number, the number as text, no version, or no object', () => {
  assert.deepEqual([{ version: 1 }, { version: 1, novel: true }].map(isUnderstood), [true, true]);
  for (const other of [{ version: 2 }, { version: 0 }, { version: '1' }, { member: 'run/critic' }, [1], [{ version: 1 }], null, 1, '1']) assert.equal(isUnderstood(other), false, JSON.stringify(other));
});
