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
 * - `form`: the form of everything the board keeps in the folder (`BOARD_FORM` in `board-form.mjs`),
 *   written once, when the board is made, before anything else of it (`folder-form.mjs`).
 * - `record.sqlite`: the board's record, which only the forwarder opens.
 * - `views`: what the forwarder publishes from the record for members to read in its place
 *   (`publication.mjs`): under `commits`, one file per publication holding the posts and facts it
 *   covers; under `messages`, a link for each record, named by its message and kind, saying where
 *   in a commit file it sits; under `threads`, one folder per thread, holding a file for each post
 *   that was ever in it; under `members`, one nested folder per member id segment, holding the
 *   member's heads, its entry of each thread it is in, the refusals of its requests and its pages of each source of its records; the
 *   publication mark, `published`, written before the record's file holds anything, so a record with
 *   no mark has lost it; and `.staging`, where the forwarder writes each view before it is put in place.
 * - `forwarders`: the board's forwarder lease (`forwarderLease`), one record saying which forwarder holds the board and
 *   until when, written by whichever forwarder claims, renews or releases it.
 * - `grants`: the grants tables, written by whoever runs the forwarder.
 * - under `members`, one nested folder per member id segment, holding the member's outbox and its
 *   state (its record, its wake record and its turn record, each kept as `owned-record.mjs` keeps a record), which
 *   only that member writes.
 *
 * `boardData` names what in the folder holds what the board keeps, each a file, or a folder once it
 * holds anything: the record, the views, the forwarder lease and the members' folders. A folder that
 * holds none of them holds no board, whatever else is in it, such as grants tables, logs or empty
 * folders, which a person writes or a board's maker makes before it holds anything.
 *
 * @param {string} root the board folder
 */
export function boardFolder(root) {
  const memberFolder = (member, ...names) => path.join(root, 'members', ...member.toPath(), ...names);
  const views = path.join(root, 'views');
  const record = path.join(root, 'record.sqlite');
  const forwarderLease = path.join(root, 'forwarders', 'lease');
  const members = path.join(root, 'members');
  return Object.freeze({
    root,
    form: path.join(root, 'form'),
    record,
    grants: path.join(root, 'grants'),
    members,
    forwarders: path.join(root, 'forwarders'),
    forwarderLease,
    boardData: Object.freeze([record, views, forwarderLease, members]),
    outbox: (member) => memberFolder(member, OUTBOX),
    state: (member) => memberFolder(member, STATE),
    memberRecord: (member) => memberFolder(member, STATE, 'member'),
    wakes: (member) => memberFolder(member, STATE, 'wakes'),
    turn: (member) => memberFolder(member, STATE, 'turn'),
    views: viewsFolder(views),
  });
}

/** Where each view lives inside a views folder, `views`: the board's own, or one being made to take its place (`publication.mjs`). */
export function viewsFolder(views) {
  const memberViews = (member, ...names) => path.join(views, 'members', ...member.toPath(), ...names);
  return Object.freeze({
    root: views,
    staging: path.join(views, '.staging'),
    mark: path.join(views, 'published'),
    commit: (number) => path.join(views, 'commits', String(number)),
    links: path.join(views, 'messages'),
    thread: (id) => path.join(views, 'threads', id.toString()),
    heads: (member) => memberViews(member, '.heads'),
    threads: (member) => memberViews(member, '.threads'),
    refusal: (member, request) => memberViews(member, '.refusals', request),
    source: ({ records, of, member }) => memberViews(member, `.${records}-${of}`),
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
