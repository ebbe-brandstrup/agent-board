import { copyFile, rm } from 'node:fs/promises';
import { a22State } from './support/places/a22-state.mjs';
import { boardPortSuite } from './support/places/board-port-suite.mjs';
import { damagedRecordsSuite, damagedUndeliverableSuite } from './support/places/damaged-records-suite.mjs';
import { inboxSuite } from './support/places/inbox-suite.mjs';
import { returnedSuite } from './support/places/returned-suite.mjs';
import { undeliverableSuite } from './support/places/undeliverable-suite.mjs';
import { recordsSuite } from './support/places/records-suite.mjs';
import { threadsSuite } from './support/places/threads-suite.mjs';
import { membersSuite } from './support/places/members-suite.mjs';
import { threadReadsSuite } from './support/places/thread-reads-suite.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { damagesOnDisk, damageFact, placeDamaged } from './support/places/local/damaged-record.mjs';
import { placeInOutbox } from './support/places/local/outbox-files.mjs';
import { memberRecordOf, recordedAsDecided, returnedAppended, undeliverableAppended, wakeRecordAsTheForwarderReadsIt } from './support/places/local/decided-records.mjs';
import { postTo } from './support/values/local/outbox-requests.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { MAX_OUTBOX_ENTRIES } from '../src/forwarder/requests.mjs';
import { MEMBERS } from './support/values/members.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { MemberId } from '../src/member-id.mjs';

/** The local board, a folder of its own for each case, opened in this process, under the factory's `options`. */
async function openLocalBoard(options) {
  const board = await newLocalBoard(options);
  return {
    portAs: (_member, command) => board.port(timingFor(command)),
    isAWaitForAPost: (longest) => longest > 0,
    holdDelivery: () => board.holdDelivery(),
    grant: (table, name) => board.grant(table, name),
    writeTable: (name, table) => board.writeGrantsText(name, JSON.stringify(table)),
    start: () => board.start(),
    stop: () => board.stop(),
    fillOutbox: (member) => placeInOutbox(boardFolder(board.folder), member, Array.from({ length: MAX_OUTBOX_ENTRIES }, () => postTo(MemberId.parse(MEMBERS.critic), 'waiting'))),
    placeRecordText: (member, text) => board.placeRecordText(member, text),
    recordCopied: () => recordCopied(boardFolder(board.folder)),
    forwarderLines: () => board.forwarderLines(),
    placeDamaged: (damages, between) => placeDamaged(board, damages, between),
    damageFact: (id, fact, between) => damageFact(board, id, fact, between),
    recordAsDecided: (records) => recordedAsDecided(board, records),
    appendUndeliverable: (facts) => undeliverableAppended(board, facts),
    appendReturned: (facts) => returnedAppended(board, facts),
    wakeRecordAsTheForwarderReadsIt: (member) => wakeRecordAsTheForwarderReadsIt(board, member),
    recordOf: (member) => memberRecordOf(board.folder, member),
    close: () => board.close(),
  };
}

boardPortSuite(openLocalBoard, { capabilities: newLocalBoard.capabilities, verifiesSenders: newLocalBoard.verifiesSenders });
a22State(openLocalBoard);
recordsSuite(openLocalBoard);
threadsSuite(openLocalBoard);
membersSuite(openLocalBoard);
threadReadsSuite(openLocalBoard);
undeliverableSuite(openLocalBoard);
returnedSuite(openLocalBoard);
inboxSuite(openLocalBoard);
damagedRecordsSuite(openLocalBoard, damagesOnDisk);
damagedUndeliverableSuite(openLocalBoard, damagesOnDisk);

/** Copies the board's record, and gives a function that puts the copy back as `KNOWN_LIMITATIONS.md` says to, a recorder's view left as it is. */
async function recordCopied({ record, views }) {
  const copy = `${record}.copy`;
  await copyFile(record, copy);
  return async () => {
    await copyFile(copy, record);
    await rm(views.root, { recursive: true });
  };
}

/** The timing a command opens the board with: its clock, the machine's by default, and the deadline its time limit sets from now, where it has one. */
function timingFor(command) {
  if (command === undefined) return undefined;
  const { timeLimit, clock = systemTiming.clock } = command;
  return timingOf(undefined, clock, timeLimit === undefined ? undefined : { deadline: clock.now() + timeLimit });
}
