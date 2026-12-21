import { a22State } from './support/places/a22-state.mjs';
import { boardPortSuite } from './support/places/board-port-suite.mjs';
import { damagedRecordsSuite } from './support/places/damaged-records-suite.mjs';
import { recordsSuite } from './support/places/records-suite.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { damagesOnDisk, damageFact, placeDamaged } from './support/places/local/damaged-record.mjs';
import { placeInOutbox } from './support/places/local/outbox-files.mjs';
import { recordedAsDecided } from './support/places/local/decided-records.mjs';
import { postTo } from './support/values/local/outbox-requests.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { MAX_OUTBOX_ENTRIES } from '../src/forwarder/requests.mjs';
import { MEMBERS } from './support/values/members.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { MemberId } from '../src/member-id.mjs';

/** The local board, a folder of its own for each case, opened in this process. */
async function openLocalBoard() {
  const board = await newLocalBoard();
  return {
    portAs: (_member, command) => board.port(timingFor(command)),
    holdDelivery: () => board.holdDelivery(),
    grant: (table, name) => board.grant(table, name),
    start: () => board.start(),
    stop: () => board.stop(),
    fillOutbox: (member) => placeInOutbox(boardFolder(board.folder), member, Array.from({ length: MAX_OUTBOX_ENTRIES }, () => postTo(MemberId.parse(MEMBERS.critic), 'waiting'))),
    placeRecordText: (member, text) => board.placeRecordText(member, text),
    placeDamaged: (damages, between) => placeDamaged(board, damages, between),
    damageFact: (id, fact, between) => damageFact(board, id, fact, between),
    recordAsDecided: (records) => recordedAsDecided(board, records),
    close: () => board.close(),
  };
}

boardPortSuite(openLocalBoard, { capabilities: newLocalBoard.capabilities, verifiesSenders: newLocalBoard.verifiesSenders });
a22State(openLocalBoard);
recordsSuite(openLocalBoard);
damagedRecordsSuite(openLocalBoard, damagesOnDisk);

/** The timing a command opens the board with: the machine's clock, and the deadline its time limit sets from now, where it has one. */
function timingFor(command) {
  if (command === undefined) return undefined;
  const { clock } = systemTiming;
  return timingOf(undefined, clock, { deadline: clock.now() + command.timeLimit });
}
