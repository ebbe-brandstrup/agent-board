import { createHash } from 'node:crypto';
import path from 'node:path';

/*
 * The reads a member's sessions on this machine were shown and the board has not yet answered.
 * Every read step keeps each id its model was shown before it asks the board, asks for every id it
 * keeps, and lets one go once the board answers about that message (`readStep`). So a read the
 * board could not answer at the moment it was shown, however it failed, is asked for again by the
 * next read step of the member on this machine: a door's, or its receiver's.
 */

/**
 * @typedef {{ id: string, answered: 'read' | 'queued' } | { id: string, refused: string, message: string, ofTheMessage: boolean } | { id: string, failed: string } | { id: string, unanswered: string, gaveUp?: true }} ReadAnswer
 *   what one ask to mark a message read came to: recorded read, or held by the board for its
 *   forwarder; refused, with the refusal's code, its own words and whether its maker marked it as
 *   one of the message (`isOfOneMessage`); failed with an error that is no refusal; or not answered,
 *   with why, as where it was not asked before the step's deadline or was given up on at it
 */

/**
 * Where the reads of `member` on `board` are kept, under this user's state folder. The board and the
 * member are named by hashes, so the path holds no character either may and no other board's or
 * member's reads.
 *
 * @param {{ stateFolder: string, board: string, member: { toString: () => string } }} input `board`
 *   the board's name as `boardName` gives it
 * @returns {{ board: string, member: string }} the folder of the board's kept reads, and the member's
 *   folder within it
 */
export function keptReadsFolders(input) {
  return keptFolders('kept-reads', input);
}

/** Where the turns `member`'s sessions on this machine began are kept, by the same rule as `keptReadsFolders`. */
export function begunTurnsFolders(input) {
  return keptFolders('begun-turns', input);
}

function keptFolders(kind, { stateFolder, board, member }) {
  const boardFolder = path.join(stateFolder, 'agent-board', kind, digest(board));
  return { board: boardFolder, member: path.join(boardFolder, digest(member.toString())) };
}

/**
 * A board's name, the same for every process that reads one configuration of it: a local board by its
 * folder, a NATS board by the account its credentials are issued for.
 *
 * @param {{ adapter: string, folder?: string, issuer?: string }} config as `readConfig` answers it
 * @returns {string}
 */
export function boardName(config) {
  return config.adapter === 'local' ? `local ${config.folder}` : `${config.adapter} ${config.issuer}`;
}

/**
 * Whether an answer lets its id go: one about the message settles it, recorded, held for the
 * forwarder or refused for that message, such as one the board does not hold. One about the board,
 * the member's credential or the connection does not, nor does an error that is no refusal: the same
 * ask may be answered later. A refusal's code alone cannot say which, as `not-granted` is both.
 *
 * @param {ReadAnswer} answer
 * @returns {boolean}
 */
export function settles(answer) {
  return 'answered' in answer || ('refused' in answer && answer.ofTheMessage);
}

/**
 * How long an id is kept with no answer is the board's `keptReadsFor`, given as `keptFor`: past it,
 * the read is let go by the next read step of any member of the board on this machine, after that
 * step's own asks, so a member's own stale read is asked for a last time where its step reaches it
 * before its deadline. It bounds what a member's kept reads hold where the board is never reached
 * again, or the member never runs again.
 *
 * @param {number} keptAt when the id was kept, in milliseconds since the epoch
 * @param {number} now
 * @param {number} keptFor the board's `keptReadsFor`, in milliseconds
 * @returns {boolean} whether the id has been kept for `keptFor`, so it is let go
 */
export function isStale(keptAt, now, keptFor) {
  return now - keptAt >= keptFor;
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}
