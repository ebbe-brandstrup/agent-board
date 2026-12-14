import path from 'node:path';

/**
 * What a board opened in a case's own process is given to start forwarders with, where the case wants
 * none started: the file of a command in a folder that is not there, so there is no `board` entry
 * beside it to start one from, as for a command whose folder was removed while it ran. Its starter
 * answers that no forwarder could be had.
 *
 * @param {string} scratch a folder of the case's own
 * @returns {{ running: string, env: Record<string, string> }} as `openLocalBoard` and `forwarderStarter` take them
 */
export function withoutBoardEntry(scratch) {
  return { running: path.join(scratch, 'no-commands-here', 'board.mjs'), env: {} };
}
