import path from 'node:path';

/**
 * The names the board gives the folders and files it keeps beside a member's segments. Each starts
 * with a dot, which no segment of a member id can hold, so no member's folder collides with them.
 */
const OUTBOX = '.outbox';
const STATE = '.state';

/**
 * Where everything of one local board lives inside its folder:
 *
 * - `record.sqlite`: the board's record, which only the forwarder writes and every member reads.
 * - `forwarders`: one record per running forwarder, each saying until when it runs, written by that forwarder alone.
 * - `grants`: the grants tables, written by whoever runs the forwarder.
 * - under `members`, one nested folder per member id segment, holding the member's outbox and its
 *   state (its record, the lock its writes of the record take, its armed receiver and its wake
 *   record), which only that member writes.
 *
 * @param {string} root the board folder
 */
export function boardFolder(root) {
  const memberFolder = (member, ...names) => path.join(root, 'members', ...member.toPath(), ...names);
  return Object.freeze({
    root,
    record: path.join(root, 'record.sqlite'),
    grants: path.join(root, 'grants'),
    members: path.join(root, 'members'),
    forwarders: path.join(root, 'forwarders'),
    outbox: (member) => memberFolder(member, OUTBOX),
    state: (member) => memberFolder(member, STATE),
    memberRecord: (member) => memberFolder(member, STATE, 'member.json'),
    writerLock: (member) => memberFolder(member, STATE, 'member.lock'),
    receiver: (member) => memberFolder(member, STATE, 'receiver.json'),
    wakes: (member) => memberFolder(member, STATE, 'wakes.sqlite'),
  });
}

/**
 * The mode a board folder is made with, so that where members run as distinct operating-system
 * users the file system refuses one member writing as another: the folders holding members' folders
 * are shared and sticky (anyone may add a folder, only its owner may remove or rename it), and every
 * other folder, a member's outbox and state and the forwarder's, is writable by its owner alone.
 *
 * @param {string[]} parts the folder's path inside the board folder, `[]` for the board folder itself
 * @returns {number}
 */
export function modeOf(parts) {
  const sharedMembersFolder = parts[0] === 'members' && !parts.some((part) => part.startsWith('.'));
  return sharedMembersFolder ? 0o1777 : 0o755;
}
