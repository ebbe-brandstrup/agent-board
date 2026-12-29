import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { openBoard } from '../src/open-board.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { runCommand } from '../src/command.mjs';
import { answerOfRead } from '../src/forwarder/submission.mjs';
import { answerOfPresence } from '../src/member-state.mjs';
import { meaningOfRetirement } from '../src/retirement.mjs';
import { MemberId } from '../src/member-id.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { EMPTY_TURN_RECORD, withPrompt } from '../src/turn-record.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/** A board folder and a grants folder no user can make, since `/dev/null` is not a folder. */
const [UNMAKEABLE_BOARD, UNMAKEABLE_GRANTS] = ['/dev/null/board', '/dev/null/grants'];
/** A NATS forwarder's standard input that gives it no signing key, so it never reaches for its server. */
const noSigningKey = async () => { throw new Error('the case gives the forwarder no signing key'); };

test("every board's forwarder takes its grants where its adapter keeps them: a local one refuses --grants, a NATS one needs it", async () => {
  const local = openBoard({ adapter: 'local', folder: UNMAKEABLE_BOARD }, { env: {}, clock: virtualClock() });
  await assert.rejects(local.forward({ grants: UNMAKEABLE_GRANTS, emit: () => {} }), refusedAs('bad-invocation'));
  const nats = openBoard({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }, { env: {}, clock: virtualClock() });
  await assert.rejects(nats.forward({ readInput: noSigningKey, emit: () => {} }), refusedAs('bad-invocation'));
});

test('a forwarder given --watch and --idle is run with both', async () => {
  const asked = [];
  const board = async () => ({ forward: async (options) => { asked.push(options); return { stopped: 'x' }; } });
  const { exitCode } = await runCommand(['forward', '--watch', '200', '--idle', '1000'], { board, readStdin: async () => '' });
  assert.deepEqual([exitCode, asked.map(({ watch, idle }) => ({ watch, idle }))], [0, [{ watch: 200, idle: 1000 }]]);
});

test("a keeper and the installation's doors run only on a NATS board: elsewhere each is refused as not-supported, exit 1", async () => {
  for (const args of [['keep'], ['issue', '--as', 'run/critic', '--grants', 'grants'], ['revoke', '--as', 'run/critic'], ['provision']]) {
    const { exitCode, value } = await runCommand(args, { board: async () => ({ port: {} }), readStdin: async () => '' });
    assert.deepEqual([exitCode, value.refused], [1, 'not-supported'], args[0]);
    assert.match(value.why, /NATS board/, args[0]);
  }
});

test("a heartbeat without --ttl keeps its member present for the board's presence lease, and with --ttl for that time", async () => {
  const asked = [];
  const io = { board: async () => ({ port: { heartbeat: async (as, ttl) => { asked.push([String(as), ttl]); return { until: 'later' }; }, successorOf: async () => undefined }, timing: timingOf({ presence: 4321 }, virtualClock()) }) };
  await runCommand(['heartbeat', '--as', 'run/critic'], io);
  await runCommand(['heartbeat', '--as', 'run/critic', '--ttl', '99'], io);
  assert.deepEqual(asked, [['run/critic', 4321], ['run/critic', 99]]);
});

test('board heartbeat prints the presence the port answers, whatever it is, and nothing it asked for', async () => {
  for (const answered of [{ present: true, until: '2026-12-01T10:00:00.000Z' }, { present: false }]) {
    const io = { board: async () => ({ port: { heartbeat: async () => answered, successorOf: async () => undefined }, timing: timingOf({}, virtualClock()) }) };
    assert.deepEqual(await runCommand(['heartbeat', '--as', 'run/critic'], io), { exitCode: 0, value: { version: 1, ...answerOfPresence(answered) } }, JSON.stringify(answered));
  }
});

test('board present prints whether the member is present and what an absence means, and nothing of its receiver or session', async () => {
  for (const present of [true, false]) {
    const port = { present: async () => ({ present, receiver: 'r', session: 's', harness: {} }), successorOf: async () => undefined };
    assert.deepEqual(await runCommand(['present', 'run/critic'], { port: async () => port }), { exitCode: 0, value: { version: 1, ...answerOfPresence({ present }) } });
  }
});

test('board read prints a read that waits with why and what it means, and one the board holds alone', async () => {
  const id = '01ARYZ6S41TSV4RRFFQ69G5FAV';
  for (const marked of [{ recorded: true }, { recorded: false, queued: 'no-forwarder' }]) {
    const { exitCode, value } = await runCommand(['read', id, '--as', 'run/critic'], { port: async () => ({ markRead: async () => marked }) });
    assert.deepEqual([exitCode, { ...value, read: value.read.toString() }], [0, { version: 1, ...answerOfRead(id, marked) }]);
  }
});

test("board state prints the member's state and since as the port gives them, for the member named", async () => {
  const asked = [];
  const port = { memberState: async (member) => { asked.push(String(member)); return { state: 'listening', since: '2026-12-01T10:00:00.000Z' }; }, successorOf: async () => undefined };
  const { exitCode, value } = await runCommand(['state', 'run/critic'], { port: async () => port });
  assert.deepEqual([exitCode, value, asked], [0, { version: 1, state: 'listening', since: '2026-12-01T10:00:00.000Z' }, ['run/critic']]);
});

test('A55 board state, board present and board heartbeat ask who the member named is retired to, and say it', async () => {
  const successors = { 'run/critic': MemberId.parse('run/lead') };
  const port = { memberState: async () => ({ state: 'deaf' }), present: async () => ({ present: true }), heartbeat: async () => ({ present: false }), successorOf: async (member) => successors[member] };
  const io = { port: async () => port, board: async () => ({ port, timing: timingOf({}, virtualClock()) }) };
  for (const args of [['state', 'run/critic'], ['present', 'run/critic'], ['heartbeat', '--as', 'run/critic']]) {
    const { value } = await runCommand(args, io);
    assert.deepEqual([String(value.retiredTo), value.means], ['run/lead', meaningOfRetirement(MemberId.parse('run/critic'), successors['run/critic'])], args[0]);
    assert.equal('retiredTo' in (await runCommand(args.with(-1, 'run/builder'), io)).value, false, args[0]);
  }
});

const [POST, THREAD] = ['01ARYZ6S41TSV4RRFFQ69G5FAV', '01ARYZ6S41TSV4RRFFQ69G5FAW'];

test('board post gives the port the thread, the fields and the question it was given, and prints what the port answers', async () => {
  const posted = [];
  const port = { post: async (message) => { posted.push(message); return { id: POST, thread: THREAD }; } };
  const { exitCode, value } = await runCommand(['post', '--from', 'run/critic', '--to', 'owner', '--thread', THREAD, '--field', 'status=done', '--question', 'tracker:7', 'hi'], { port: async () => port });
  assert.deepEqual([exitCode, String(posted[0]?.thread), posted[0]?.fields], [0, THREAD, { status: 'done', question: { source: 'tracker', id: '7' } }]);
  assert.deepEqual(value, { version: 1, id: POST, thread: THREAD });
});

/**
 * A command's io over a board whose critic has a folder for files, and is retired to `retiredTo` where that is
 * given, and whose look-up of a post is `show`, keeping in order each copy and each post asked of it.
 */
function attachingIo({ copy = async () => {}, retiredTo, show = async () => { throw new BoardRefusal('unknown-message', 'why'); } } = {}) {
  const asked = [];
  const port = {
    members: async () => [{ id: MemberId.parse('run/critic'), files: { at: '/shared', seen: '/inbox' }, retiredTo }],
    show,
    post: async ({ id, attachments }) => { asked.push(['post', String(id), attachments]); return { id: POST, thread: POST }; },
  };
  const copyFiles = async (folder, copies) => { asked.push(['copy', folder, copies]); await copy(); };
  return { asked, io: { port: async () => port, clock: virtualClock(), absolutePath: (file) => `/work/${file}`, copyFiles } };
}
const ATTACHING = ['post', '--from', 'run/builder', '--to', 'run/critic', '--id', POST, '--attach', 'plan.md', 'hi'];

test('board post copies the files it is given and then posts, naming each as its recipient sees it', async () => {
  const { asked, io } = attachingIo();
  assert.equal((await runCommand(ATTACHING, io)).exitCode, 0);
  assert.deepEqual(asked, [['copy', '/shared', [{ from: '/work/plan.md', to: `/shared/${POST}/plan.md` }]], ['post', POST, [`/inbox/${POST}/plan.md`]]]);
});

test('board post given files with no --id copies them under the id it posts under', async () => {
  const { asked, io } = attachingIo();
  await runCommand(ATTACHING.filter((word) => word !== '--id' && word !== POST), io);
  const [, id, [seen]] = asked[1];
  assert.equal(seen, `/inbox/${id}/plan.md`);
  assert.equal(asked[0][2][0].to, `/shared/${id}/plan.md`);
});

test('a copy that fails posts nothing, and files for a member the sender may not post to are neither copied nor posted', async () => {
  const failing = attachingIo({ copy: async () => { throw new BoardRefusal('no-attachments', 'why'); } });
  assert.equal((await runCommand(ATTACHING, failing.io)).value.refused, 'no-attachments');
  assert.deepEqual(failing.asked.map(([kind]) => kind), ['copy']);
  const other = attachingIo();
  assert.equal((await runCommand(ATTACHING.map((word) => (word === 'run/critic' ? 'run/outsider' : word)), other.io)).value.refused, 'not-granted');
  assert.deepEqual(other.asked, []);
});

test('files for a retired member are neither copied nor posted, and the refusal names its successor, whether or not an id was given', async () => {
  for (const args of [ATTACHING, ATTACHING.filter((word) => word !== '--id' && word !== POST)]) {
    const { asked, io } = attachingIo({ retiredTo: MemberId.parse('run/lead') });
    const { value } = await runCommand(args, io);
    assert.deepEqual([value.refused, asked], ['retired', []]);
    assert.match(value.why, /writes to run\/lead instead/);
  }
});

test("files sent again under the id of the sender's own post, whose recipient was retired since, are copied and posted, and nothing is posted where the copy or the look-up is refused", async () => {
  const [from, to, retiredTo] = ['run/builder', 'run/critic', 'run/lead'].map((id) => MemberId.parse(id));
  const refusal = (code) => async () => { throw new BoardRefusal(code, 'why'); };
  const show = async (reader, id) => (reader.equals(from) && String(id) === POST ? { from, to } : refusal('unknown-message')());
  const again = async (given) => {
    const { asked, io } = attachingIo({ retiredTo, show, ...given });
    return [(await runCommand(ATTACHING, io)).value.refused, asked.map(([kind]) => kind)];
  };
  assert.deepEqual(await again(), [undefined, ['copy', 'post']]);
  for (const code of ['no-attachments', 'id-reused']) assert.deepEqual(await again({ copy: refusal(code) }), [code, ['copy']]);
  assert.deepEqual(await again({ show: refusal('bad-record') }), ['bad-record', []]);
});

test('each word on a post or a thread is asked of the port as what it is, and is answered by what was asked for, with what a wait means', async () => {
  for (const [args, about, request, named] of [
    [['file', POST, THREAD], POST, { kind: 'file', thread: THREAD }, { filed: POST, thread: THREAD }],
    [['file', POST, 'new'], POST, { kind: 'file', thread: POST }, { filed: POST, thread: POST }],
    [['place', THREAD, '--project', 'p', '--effort', 'e'], THREAD, { kind: 'place', project: 'p', effort: 'e' }, { placed: THREAD, project: 'p', effort: 'e' }],
    [['finish', THREAD], THREAD, { kind: 'finish' }, { finished: THREAD }],
    [['reopen', THREAD], THREAD, { kind: 'reopen' }, { reopened: THREAD }],
  ]) {
    const asked = [];
    const answers = [{ recorded: true }, { recorded: false, queued: 'no-forwarder' }];
    const port = { recordInTheLog: async (member, given) => { asked.push([String(member), String(given.about), JSON.parse(JSON.stringify(given.request))]); return answers.shift(); } };
    const [held, waiting] = [await runCommand([...args, '--as', 'owner'], { port: async () => port }), await runCommand([...args, '--as', 'owner'], { port: async () => port })];
    assert.deepEqual(asked[0], ['owner', about, request], args.join(' '));
    assert.deepEqual([held.exitCode, JSON.parse(JSON.stringify(held.value))], [0, { version: 1, ...named }], args.join(' '));
    assert.deepEqual(JSON.parse(JSON.stringify(waiting.value)), { version: 1, ...named, queued: 'no-forwarder', means: waiting.value.means }, args.join(' '));
    assert.match(waiting.value.means ?? '', /fact is recorded once a forwarder takes/, args.join(' '));
  }
});

test('board place given neither a project nor an effort is a bad invocation, with nothing asked of the board', async () => {
  const { exitCode, value } = await runCommand(['place', THREAD, '--as', 'owner'], { port: async () => assert.fail('the board was reached') });
  assert.deepEqual([exitCode, value.refused], [2, 'bad-invocation']);
  assert.match(value.why, /--project/);
});

test('board threads asks the port for the threads its options name, and says beside its answer what each state of those in them means', async () => {
  const asked = [];
  const given = { threads: [{ id: THREAD, participants: [{ id: 'run/critic', state: 'deaf' }, { id: 'run/builder', state: 'working' }] }, { id: POST, unreadable: 'why' }], revision: 'rev-1', next: '7', total: { threads: 3, unread: 1 } };
  const io = { port: async () => ({ threads: async (reader, listing) => { asked.push([String(reader), listing]); return given; } }) };
  const all = await runCommand(['threads', '--as', 'owner', '--open', '--kind', 'aside', '--kind', 'conversation', '--project', 'p', '--effort', 'e', '--of', 'run/builder', '--if-changed', 'rev-0', '--after', '9', '--limit', '0'], io);
  await runCommand(['threads', '--as', 'owner'], io);
  assert.deepEqual(asked, [
    ['owner', { open: true, kinds: ['aside', 'conversation'], project: 'p', effort: 'e', of: MemberId.parse('run/builder'), ifChanged: 'rev-0', after: '9', limit: 0 }],
    ['owner', { open: false, kinds: undefined, project: undefined, effort: undefined, of: undefined, ifChanged: undefined, after: undefined, limit: undefined }],
  ]);
  const { means, ...answer } = all.value;
  assert.deepEqual([all.exitCode, answer, Object.keys(means).sort()], [0, { version: 1, ...given }, ['deaf', 'working']]);
});

test('A72: board threads passes through { unchanged: true, revision } with version 1 and no means', async () => {
  const io = { port: async () => ({ threads: async () => ({ unchanged: true, revision: 'rev-1' }) }) };
  const { exitCode, value } = await runCommand(['threads', '--as', 'owner', '--if-changed', 'rev-1'], io);
  assert.deepEqual([exitCode, value], [0, { version: 1, unchanged: true, revision: 'rev-1' }]);
});

test('A76: board post forwards --timeout to io.port and prints pending answers', async () => {
  const asked = [];
  const io = {
    port: async (options) => {
      asked.push(options);
      return { post: async () => ({ id: POST, pending: true, means: 'still waiting' }) };
    },
  };
  const { exitCode, value } = await runCommand(['post', '--from', 'owner', '--to', 'run/critic', '--timeout', '500', 'hi'], io);
  assert.deepEqual([exitCode, value, asked], [0, { version: 1, id: POST, pending: true, means: 'still waiting' }, [{ timeout: 500 }]]);
});

test("board thread prints the posts the port gives of the thread, for the member named", async () => {
  const asked = [];
  const port = { thread: async (reader, id) => { asked.push([String(reader), String(id)]); return [{ id: POST }]; } };
  const { exitCode, value } = await runCommand(['thread', THREAD, '--as', 'owner'], { port: async () => port });
  assert.deepEqual([exitCode, value, asked], [0, { version: 1, posts: [{ id: POST }] }, [['owner', THREAD]]]);
});

test('board show prints the post the port gives, for the member named', async () => {
  const asked = [];
  const post = { kind: 'post', id: POST, thread: THREAD, text: 'hello', fields: { status: 'done' } };
  const port = { show: async (reader, id) => { asked.push([String(reader), String(id)]); return post; } };
  const { exitCode, value } = await runCommand(['show', POST, '--as', 'owner'], { port: async () => port });
  assert.deepEqual([exitCode, value, asked], [0, { version: 1, ...post }, [['owner', POST]]]);
});

test('board members prints the members the port gives the one named, and what each state among them means', async () => {
  const asked = [];
  const members = [{ id: 'run/critic', role: 'critic', state: 'deaf' }, { id: 'run/builder', state: 'working', since: '2026-12-01T10:00:00.000Z' }];
  const port = { members: async (reader) => { asked.push(String(reader)); return members; } };
  const { exitCode, value: { means, ...answer } } = await runCommand(['members', '--as', 'owner'], { port: async () => port });
  assert.deepEqual([exitCode, answer, Object.keys(means).sort(), asked], [0, { version: 1, members }, ['deaf', 'working'], ['owner']]);
});

/** A port that holds one member's turn record, whose turn has the typed message `POST`, and the thread `THREAD` alone. */
function turnPort() {
  const held = { record: withPrompt(EMPTY_TURN_RECORD, { id: POST, turn: 't1', text: 'one' }) };
  const critic = MemberId.parse('run/critic');
  const owner = MemberId.parse('owner');
  return { held, port: {
    changeTurn: async (member, change) => { held.member = String(member); held.record = await change(held.record); return held.record; },
    thread: async (_, id) => { if (String(id) !== THREAD) throw new BoardRefusal('unknown-thread', 'why'); return [{ id: POST, from: owner, to: critic }]; },
  } };
}

test('board ask records what the agent says of its reply or of one message, and answers with it', async () => {
  const { held, port } = turnPort();
  const io = { port: async () => port };
  for (const [args, answer] of [[[THREAD], { ask: THREAD }], [['none'], { ask: 'none' }], [['new', '--message', POST], { ask: 'new', message: POST }]]) {
    const { exitCode, value } = await runCommand(['ask', ...args, '--as', 'run/critic'], io);
    assert.deepEqual([exitCode, JSON.parse(JSON.stringify(value))], [0, { version: 1, ...answer }], args.join(' '));
  }
  assert.deepEqual([held.member, held.record.said], ['run/critic', { reply: [THREAD, 'none'], messages: { [POST]: 'new' } }]);
});

test('board ask refuses a message the turn does not hold and a thread the board does not hold, and records neither', async () => {
  const { held, port } = turnPort();
  const [before, other] = [held.record, '01ARYZ6S41TSV4RRFFQ69G5FAZ'];
  const refusalOf = async (args) => { const { exitCode, value } = await runCommand(['ask', ...args, '--as', 'run/critic'], { port: async () => port }); return [exitCode, value.refused]; };
  assert.deepEqual(await refusalOf(['new', '--message', other]), [2, 'bad-invocation']);
  assert.deepEqual(await refusalOf([other]), [1, 'unknown-thread']);
  assert.deepEqual(held.record, before);
});

test('A78: board ask refuses a visible cross-agent thread that the caller is not a party to', async () => {
  const { held, port } = turnPort();
  const before = held.record;
  const crossOnly = { ...port, thread: async () => [{ id: POST, from: MemberId.parse('run/a'), to: MemberId.parse('run/b') }] };
  const { exitCode, value } = await runCommand(['ask', THREAD, '--as', 'run/critic'], { port: async () => crossOnly });
  assert.deepEqual([exitCode, value.refused], [1, 'unknown-thread']);
  assert.deepEqual(held.record, before);
});

test('board typed declares a text, or standard input for `-`, each time as a declaration of its own, with the reference it is given', async () => {
  const { held, port } = turnPort();
  const io = { port: async () => port, readStdin: async () => 'from input', clock: virtualClock() };
  for (const args of [['the brief', '--ref', 'mail:7'], ['-']]) assert.deepEqual(await runCommand(['typed', '--as', 'run/critic', ...args], io), { exitCode: 0, value: { version: 1, declared: true } });
  const [first, second] = held.record.declared;
  assert.deepEqual([first, second], [{ id: first.id, text: 'the brief', ref: { source: 'mail', id: '7' } }, { id: second.id, text: 'from input' }]);
  assert.notEqual(first.id, second.id);
});
