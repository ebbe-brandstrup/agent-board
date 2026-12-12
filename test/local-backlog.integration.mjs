import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { placeInOutbox } from './support/places/local/outbox-files.mjs';
import { postTo, waitingAcknowledgement } from './support/values/local/outbox-requests.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { MAX_SERVED_OUTBOX_ENTRIES } from '../src/local/outbox.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { requestFileName } from '../src/forwarder/requests.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemTiming } from './support/values/clock.mjs';

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
const { DatabaseSync } = await loadSqlite();
/** The most lookups in the record a pass makes for one request, whatever its kind. */
const LOOKUPS_PER_REQUEST = 8;
/** An outbox far past the forwarder's bound, as only something other than the member's commands can make. */
const OVERFULL = 20_000;

const malformed = (request) => ({ ...request, text: 'not a request' });

/** Records a refusal of each request, as a forwarder that decided them earlier would have. */
function decidedEarlier(file, requests) {
  openRecordForWriting(file, { clock: systemTiming.clock }).close();
  const database = new DatabaseSync(file);
  try {
    database.exec('BEGIN IMMEDIATE');
    const refuse = database.prepare("INSERT INTO refusals (owner, request, code, why) VALUES (?, ?, 'bad-record', 'refused earlier')");
    for (const { asked } of requests) refuse.run(builder.toString(), requestFileName(asked));
    database.exec('COMMIT');
  } finally {
    database.close();
  }
}

/** The record the forwarder opens, counting each lookup made in it and each decision given to it. */
const countingRecord = (counts) => (file) => {
  const record = openRecordForWriting(file, { clock: systemTiming.clock });
  const counted = (lookup) => (...args) => ((counts.lookups += 1), lookup(...args));
  return {
    ...Object.fromEntries(Object.entries(record).map(([name, operation]) => [name, counted(operation)])),
    decideAll: (chooses) => ((counts.decisions += chooses.length), record.decideAll(chooses)),
    close: record.close,
  };
};

describe("one member's outbox, full of any kind of request, costs a pass a bounded amount of work, and another member's post goes through in it", () => {
  let board;
  let files;
  let signal;
  beforeEach(async (t) => {
    signal = t.signal;
    board = await newLocalBoard();
    files = boardFiles(board.folder, signal);
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  /** One pass over the builder's outbox and one post of the critic's, with what the pass did in the record. */
  const onePassWithOthersPost = async () => {
    await files.writeToOutbox(critic, postTo(builder, 'from another member').asked, postTo(builder, 'from another member').text);
    const counts = { lookups: 0, decisions: 0 };
    await board.allowForwarders();
    await runForwarder(board.folder, { emit: () => {}, timing: systemTiming, openRecord: countingRecord(counts) });
    const othersPostRecorded = (await files.recordedPosts()).some(({ from }) => from.equals(critic));
    return { ...counts, othersPostRecorded };
  };
  /** An outbox as full as the forwarder serves. */
  const full = (make) => Array.from({ length: MAX_SERVED_OUTBOX_ENTRIES }, make);
  const toCritic = () => postTo(critic, 'queued');

  const rows = {
    'acknowledgements that would only wait': () => placeInOutbox(files.folder, builder, full(waitingAcknowledgement)),
    'acknowledgements whose files are not requests': () => placeInOutbox(files.folder, builder, full(() => malformed(waitingAcknowledgement()))),
    'posts whose files are not requests': () => placeInOutbox(files.folder, builder, full(() => malformed(toCritic()))),
    'posts decided earlier and not yet tidied away': async () => {
      const requests = full(toCritic);
      decidedEarlier(files.folder.record, requests);
      await placeInOutbox(files.folder, builder, requests);
    },
    'posts queued for delivery': () => placeInOutbox(files.folder, builder, full(toCritic)),
  };
  for (const [what, placeTheOutbox] of Object.entries(rows)) {
    test(`a full outbox of ${what}`, async () => {
      await placeTheOutbox();
      const pass = await onePassWithOthersPost();
      assert.ok(pass.othersPostRecorded);
      assert.ok(pass.lookups <= LOOKUPS_PER_REQUEST * (MAX_SERVED_OUTBOX_ENTRIES + 1), JSON.stringify(pass));
      assert.ok(pass.decisions <= MAX_SERVED_OUTBOX_ENTRIES + 1, JSON.stringify(pass));
    });
  }

  test(`an outbox of ${OVERFULL} entries costs a pass no lookup and no decision, and its member's own commands are refused outbox-full`, async () => {
    await placeInOutbox(files.folder, builder, [toCritic(), ...Array.from({ length: OVERFULL - 1 }, waitingAcknowledgement)]);
    const pass = await onePassWithOthersPost();
    assert.ok(pass.lookups <= LOOKUPS_PER_REQUEST && pass.decisions === 1 && pass.othersPostRecorded, `no more than the other member's post: ${JSON.stringify(pass)}`);
    assert.deepEqual((await files.recordedPosts()).filter(({ from }) => from.equals(builder)), []);
    await board.start();
    const refused = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'past the bound']);
    assert.deepEqual([refused.status, refused.value.refused], [1, 'outbox-full']);
  });
});
