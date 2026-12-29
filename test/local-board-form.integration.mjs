import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { BOARD_FORM } from '../src/board-form.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf } from '../src/local/board-folders.mjs';
import { boardFolderInThisForm } from '../src/local/folder-opening.mjs';
import { takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { localMemberRecords } from '../src/local/member-records.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { publish } from '../src/local/publication.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { TURN_RECORDS } from '../src/local/turn-records.mjs';
import { changeWakeRecord } from '../src/local/wake-records.mjs';
import { ASKS, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { memberRecordOperations } from '../src/member-records.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal, ofOneMessage } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { timingOf } from '../src/timing.mjs';
import { timeText } from '../src/time-forms.mjs';
import { withPrompt } from '../src/turn-record.mjs';
import { withWake } from '../src/wake-record.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { virtualClock } from './support/values/clock.mjs';

const CHANGE_THE_FORM = "the form of what a local board keeps in its folder changed, so a board folder made before cannot be read: give BOARD_FORM in src/board-form.mjs a new value, and write what the folder holds here in the new form";

const newScratch = scratchFolders('board-form-');

/** The tables, indexes and trigger of a local board's record, as a board of the form `8-prompted` holds them: written by hand, so no change to what makes them changes these. */
const HELD_RECORD = {
  form: '9-owner-reads',
  statements: [
    'CREATE INDEX acknowledged ON posts (acknowledged_in, recipient) WHERE acknowledged_in IS NOT NULL',
    'CREATE INDEX acknowledged_by ON posts (recipient, acknowledged_in)',
    'CREATE INDEX facts_by_commit ON facts (recorded_in)',
    'CREATE INDEX facts_received ON facts (recipient, recipient_ordinal)',
    'CREATE INDEX facts_sent ON facts (sender, sender_ordinal)',
    'CREATE INDEX filed_in ON facts (thread) WHERE thread IS NOT NULL',
    'CREATE INDEX left_unread ON posts (left_unread_in, recipient) WHERE left_unread_in IS NOT NULL',
    'CREATE INDEX left_unread_by ON posts (recipient, left_unread_in)',
    'CREATE INDEX posted_in ON posts (thread)',
    'CREATE INDEX posts_by_commit ON posts (recorded_in)',
    'CREATE INDEX received ON posts (recipient, received_ordinal)',
    'CREATE INDEX received_in ON posts (recipient, recorded_in)',
    'CREATE INDEX refusals_by_commit ON refusals (recorded_in)',
    'CREATE INDEX sent ON posts (sender, sent_ordinal)',
    'CREATE INDEX unacknowledged ON posts (recipient, seq) WHERE acknowledged_in IS NULL',
    'CREATE INDEX unread ON posts (recipient, seq) WHERE left_unread_in IS NULL',
    'CREATE TABLE commits (only INTEGER PRIMARY KEY CHECK (only = 1), number INTEGER NOT NULL)',
    'CREATE TABLE facts (seq INTEGER PRIMARY KEY, about TEXT NOT NULL, kind TEXT NOT NULL, thread TEXT, record TEXT NOT NULL, recorded_in INTEGER NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, sender_ordinal INTEGER NOT NULL, recipient_ordinal INTEGER NOT NULL, UNIQUE (about, kind))',
    'CREATE TABLE posts (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, sender TEXT NOT NULL, recipient TEXT NOT NULL, reply_to TEXT, thread TEXT NOT NULL, record TEXT NOT NULL, recorded_in INTEGER NOT NULL, acknowledged_in INTEGER, left_unread_in INTEGER, sent_ordinal INTEGER NOT NULL, received_ordinal INTEGER NOT NULL)',
    'CREATE TABLE refusals (owner TEXT NOT NULL, request TEXT NOT NULL, code TEXT NOT NULL, why TEXT NOT NULL, of_one_message INTEGER NOT NULL, recorded_in INTEGER NOT NULL, PRIMARY KEY (owner, request)) WITHOUT ROWID',
    'CREATE TABLE tokens (number INTEGER PRIMARY KEY, token TEXT NOT NULL)',
    "CREATE TRIGGER a_post_leaves_the_unread AFTER INSERT ON facts WHEN NEW.kind IN ('read', 'returned') BEGIN UPDATE posts SET left_unread_in = NEW.recorded_in WHERE id = NEW.about AND left_unread_in IS NULL; END",
  ],
};

/** A statement as SQLite keeps it, with its runs of white space made one space and none inside its parentheses. */
const asWritten = (sql) => sql.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')');

test("the record a local board makes holds the tables its form says, so a change to them changes the board's form", async () => {
  const file = path.join(await newScratch(), 'record.sqlite');
  openRecordForWriting(file, { clock: virtualClock() }).close();
  const { DatabaseSync } = await loadSqlite();
  const database = new DatabaseSync(file, { readOnly: true });
  const statements = database.prepare('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name').all().map(({ sql }) => asWritten(sql));
  database.close();
  assert.deepEqual({ form: BOARD_FORM, statements }, HELD_RECORD, CHANGE_THE_FORM);
});

const POST_ID = '01JDQ0000000000000000000P1';
const REFUSED_ID = '01JDQ0000000000000000000P2';
const AT = '2026-12-08T10:00:00.000Z';
const ENTRY = (kind, at, length, seq = 1) => `{"seq":${seq},"id":"${POST_ID}","kind":"${kind}","commit":1,"at":${at},"length":${length}}`;
const PAGE = (...entries) => `{"commit":1,"entries":[${entries.join(',')}]}`;
const COMMIT_LINE = '{"commit":1,"token":"<32 hex digits>"}\n';
const POST_LINE = `{"seq":1,"record":{"kind":"post","id":"${POST_ID}","from":"run/builder","to":"run/critic","text":"a question","verifiedBy":"grants-alone","thread":"${POST_ID}","at":"${AT}"}}\n`;
const FACT_LINE = `{"seq":2,"record":{"kind":"fact","id":"${POST_ID}.delivered","fact":"delivered","about":"${POST_ID}","by":"run/builder","at":"${AT}"}}\n`;
const UNDELIVERABLE_LINE = `{"seq":3,"record":{"kind":"fact","id":"${POST_ID}.undeliverable","fact":"undeliverable","about":"${POST_ID}","by":"run/critic","at":"${AT}","state":"deaf"}}\n`;
const FACTS_PAGE = PAGE(ENTRY('delivered', 282, 185, 2), ENTRY('undeliverable', 468, 207, 3));

const THREAD_ENTRY = (unread) => `{"id":"${POST_ID}","firstLine":"a question","first":"${POST_ID}","last":"${POST_ID}","lastFrom":"run/builder","unread":${unread},"finished":false,"filings":{"agent":0,"default":0,"unfiled":0,"aside":0},"kind":"conversation","participants":["run/builder","run/critic"]}`;

/**
 * Every file a local board of the form `8-prompted` holds once a forwarder claims its lease, a post from the
 * builder to the critic is requested, recorded with its delivered and undeliverable facts and
 * published with a refusal of another of the builder's requests, and the critic has beaten its heart and been woken with the post: its name,
 * and its text, a link's target, or `folder`. Written by hand, so no change to what writes them
 * changes these. The record is held by the case above; the tokens of the commit file and the publication mark are made at
 * random, so each is held as its shape.
 */
const HELD_FOLDER = {
  form: '9-owner-reads',
  files: {
    'form': '9-owner-reads',
    'forwarders': 'folder',
    'forwarders/lease': 'folder',
    'forwarders/lease/0': 'folder',
    'forwarders/lease/0/0.json': '{"holder":"the-forwarder","until":"2026-12-08T10:01:00.000Z","pid":"1"}',
    'grants': 'folder',
    'members': 'folder',
    'members/run': 'folder',
    'members/run/builder': 'folder',
    'members/run/builder/.outbox': 'folder',
    [`members/run/builder/.outbox/${POST_ID}.json`]: '{"kind":"post","to":"run/critic","text":"a question"}',
    'members/run/critic': 'folder',
    'members/run/critic/.state': 'folder',
    'members/run/critic/.state/member': 'folder',
    'members/run/critic/.state/member/0': 'folder',
    'members/run/critic/.state/member/0/0.json': `{"turn":"out","session":"_board-heartbeat","until":"2026-12-08T10:01:00.000Z","waiterSince":"${AT}","renewedAt":"${AT}"}`,
    'members/run/critic/.state/turn': 'folder',
    'members/run/critic/.state/turn/0': 'folder',
    'members/run/critic/.state/turn/0/0.json': `{"prompts":[{"id":"${POST_ID}","turn":"t1","text":"dpLDrTVAu4A8Ags67mbNiIcSMjTqDG5xQ8Ct1z_0Me0"}],"said":{"reply":[],"messages":{}},"declared":[],"posts":[],"asks":[],"filed":[],"untold":[]}`,
    'members/run/critic/.state/wakes': 'folder',
    'members/run/critic/.state/wakes/0': 'folder',
    'members/run/critic/.state/wakes/0/0.json': `{"last":"${AT}","runs":{"s1":{"${POST_ID}":{"state":"handed","since":"${AT}"}}}}`,
    'record.sqlite': 'the record',
    'views': 'folder',
    'views/.staging': 'folder',
    'views/commits': 'folder',
    'views/commits/1': COMMIT_LINE + POST_LINE + FACT_LINE + UNDELIVERABLE_LINE,
    'views/members': 'folder',
    'views/members/run': 'folder',
    'views/members/run/builder': 'folder',
    'views/members/run/builder/.facts-sender': 'folder',
    'views/members/run/builder/.facts-sender/2': 'folder',
    'views/members/run/builder/.facts-sender/2/0': 'folder',
    'views/members/run/builder/.facts-sender/2/0/0.json': FACTS_PAGE,
    'views/members/run/builder/.posts-sender': 'folder',
    'views/members/run/builder/.posts-sender/1': 'folder',
    'views/members/run/builder/.posts-sender/1/0': 'folder',
    'views/members/run/builder/.posts-sender/1/0/0.json': PAGE(ENTRY('post', 56, 225)),
    'views/members/run/builder/.refusals': 'folder',
    [`views/members/run/builder/.refusals/${REFUSED_ID}.json`]: '{"commit":1,"code":"not-granted","why":"run/builder may not post to run/other","ofOneMessage":true}',
    'views/members/run/builder/.threads': 'folder',
    [`views/members/run/builder/.threads/1.open.read.conversation.=.=.1.${POST_ID}`]: THREAD_ENTRY(0),
    'views/members/run/critic': 'folder',
    'views/members/run/critic/.facts-recipient': 'folder',
    'views/members/run/critic/.facts-recipient/2': 'folder',
    'views/members/run/critic/.facts-recipient/2/0': 'folder',
    'views/members/run/critic/.facts-recipient/2/0/0.json': FACTS_PAGE,
    'views/members/run/critic/.heads': 'folder',
    'views/members/run/critic/.heads/1': `{"commit":1,"unread":["${POST_ID}"],"unacknowledged":["${POST_ID}"]}`,
    'views/members/run/critic/.posts-recipient': 'folder',
    'views/members/run/critic/.posts-recipient/1': 'folder',
    'views/members/run/critic/.posts-recipient/1/0': 'folder',
    'views/members/run/critic/.posts-recipient/1/0/0.json': PAGE(ENTRY('post', 56, 225)),
    'views/members/run/critic/.threads': 'folder',
    [`views/members/run/critic/.threads/1.open.unread.conversation.=.=.1.${POST_ID}`]: THREAD_ENTRY(1),
    'views/messages': 'folder',
    [`views/messages/${POST_ID}.delivered`]: '-> 1.282.185:run/builder:run/critic',
    [`views/messages/${POST_ID}.post`]: '-> 1.56.225:run/builder:run/critic',
    [`views/messages/${POST_ID}.undeliverable`]: '-> 1.468.207:run/builder:run/critic',
    'views/published': 'folder',
    'views/published/0': 'folder',
    'views/published/0/0.json': '{"commit":1,"token":"<32 hex digits>","board":"<32 hex digits>"}',
    'views/threads': 'folder',
    [`views/threads/${POST_ID}`]: 'folder',
    [`views/threads/${POST_ID}/1.${POST_ID}`]: '',
  },
};

/** Each entry under `root` by its path inside it: a file's text, a link's target after `-> `, or `folder`; the record and each random token named for what they are. */
async function heldUnder(root) {
  const held = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const name = path.relative(root, file);
    if (entry.isDirectory()) held[name] = 'folder';
    else if (entry.isSymbolicLink()) held[name] = `-> ${await readlink(file)}`;
    else if (name === 'record.sqlite') held[name] = 'the record';
    else held[name] = (await readFile(file, 'utf8')).replace(/"(token|board)":"[0-9a-f]{32}"/g, '"$1":"<32 hex digits>"');
  }
  return held;
}

test("what a local board keeps in its folder for one post, its facts and one refusal, its views, its forwarder lease and its members' files, is what its form says, so a change to them changes the board's form", async () => {
  const clock = virtualClock();
  const timing = timingOf(undefined, clock);
  const root = path.join(await newScratch(), 'board');
  await boardFolderInThisForm(root, clock.now);
  const folder = boardFolder(root);
  const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
  const id = BoardId.parse(POST_ID);
  const request = { name: requestFileName({ message: id, fact: ASKS.post, attempt: BoardId.parse('01JDQ0000000000000000000A1') }), text: serialiseRequest(postRequest({ to: critic, text: 'a question' })) };
  await writeIntoOutbox(await ownFoldersOf(folder, builder), request, { now: clock.now });
  const record = openRecordForWriting(folder.record, { clock });
  try {
    await record.decideAll([
      () => ({ outcome: 'recorded', records: [newPost({ id, from: builder, to: critic, text: 'a question', verifiedBy: 'grants-alone', at: timeText(clock.now()), threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: builder, at: timeText(clock.now()) }), newFact({ fact: 'undeliverable', about: id, by: critic, at: timeText(clock.now()), state: 'deaf' })] }),
      () => ({ outcome: 'refused', owner: builder, name: `${REFUSED_ID}.json`, refusal: ofOneMessage(new BoardRefusal('not-granted', 'run/builder may not post to run/other')) }),
    ]);
    await publish(folder, record, { now: clock.now });
  } finally {
    record.close();
  }
  await takeForwarderLease(folder, { holder: 'the-forwarder', length: 60_000, pid: '1' }, { clock });
  await memberRecordOperations(localMemberRecords(folder, timing), { clock, harnessLives: async () => 'unknown' }).heartbeat(critic, 60_000);
  await changeWakeRecord(folder, critic, (wakes, read) => withWake(wakes, { session: SessionId.parse('s1'), ids: [id], at: clock.now(), follows: undefined }, read), timing);
  await TURN_RECORDS.change(folder, critic, (turn) => withPrompt(turn, { id: POST_ID, turn: 't1', text: 'one' }), timing);
  assert.deepEqual({ form: BOARD_FORM, files: await heldUnder(root) }, HELD_FOLDER, CHANGE_THE_FORM);
});
