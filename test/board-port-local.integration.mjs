import { a22State } from './support/places/a22-state.mjs';
import { boardPortSuite } from './support/places/board-port-suite.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { placeInOutbox } from './support/places/local/outbox-files.mjs';
import { postTo } from './support/values/local/outbox-requests.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { MAX_OUTBOX_ENTRIES } from '../src/forwarder/requests.mjs';
import { MEMBERS } from './support/values/members.mjs';
import { MemberId } from '../src/member-id.mjs';

/** The local board, a folder of its own for each case, opened in this process. */
async function openLocalBoard() {
  const board = await newLocalBoard();
  return {
    portAs: () => board.port(),
    grant: (table, name) => board.grant(table, name),
    start: () => board.start(),
    stop: () => board.stop(),
    fillOutbox: (member) => placeInOutbox(boardFolder(board.folder), member, Array.from({ length: MAX_OUTBOX_ENTRIES }, () => postTo(MemberId.parse(MEMBERS.critic), 'waiting'))),
    placeRecordText: (member, text) => board.placeRecordText(member, text),
    close: () => board.close(),
  };
}

boardPortSuite(openLocalBoard, { capabilities: newLocalBoard.capabilities, verifiesSenders: newLocalBoard.verifiesSenders });
a22State(openLocalBoard);
