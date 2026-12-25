import path from 'node:path';
import { isAbsolutePath, MAX_PATH_LENGTH } from './absolute-path.mjs';
import { BoardRefusal } from './refusal.mjs';

/** The most files one post is sent with. */
export const MAX_ATTACHMENTS = 16;

/** The most bytes JSON takes for one character of a path: `\uXXXX`, which it writes a lone surrogate as. */
const MAX_ESCAPED_BYTES = 6;

/** The most bytes a post's attachments take as JSON. */
export const MAX_ATTACHMENTS_BYTES = '"attachments":[],'.length + MAX_ATTACHMENTS * (MAX_PATH_LENGTH * MAX_ESCAPED_BYTES + '"",'.length);

/** The names a folder gives itself and the one that holds it, which name no file in it. */
const NOT_A_FILE = ['', '.', '..'];

/**
 * Where each file sent with a post is copied, and how the post names it. The files of one post have
 * a folder of their own among their recipient's files, named for the post's id, so posting again
 * under that id names the same places. Two files of one name get two names there.
 *
 * @param {object} sent
 * @param {import('./ids.mjs').BoardId} sent.post the post's id
 * @param {import('./grants.mjs').FilesFolder | undefined} sent.files the recipient's folder for files, if its entry names one
 * @param {string[]} sent.paths the absolute path of each file, as its sender reaches it, at least one
 * @returns {{ copy: { from: string, to: string }, seen: string }[]} for each file, in the order given,
 *   the copy to make, as the sender reaches both ends, and the path the recipient sees it under
 * @throws {BoardRefusal} `no-attachments` where the recipient has no folder for files; `bad-invocation`
 *   for more than `MAX_ATTACHMENTS` files, or a path that ends in no file name, or in one the board cannot carry
 */
export function attachmentPlan({ post, files, paths }) {
  if (files === undefined) throw new BoardRefusal('no-attachments', "the recipient's grants entry names no folder for files sent to it, so it could not read them; put what it needs in the text");
  if (paths.length > MAX_ATTACHMENTS) throw new BoardRefusal('bad-invocation', `a post is sent with at most ${MAX_ATTACHMENTS} files, not ${paths.length}`);
  const names = distinctNames(paths.map(fileNameOf));
  return paths.map((from, index) => {
    const seen = attachedPath(files.seen, post, names[index]);
    if (!isAbsolutePath(seen)) throw new BoardRefusal('bad-invocation', `the name of ${JSON.stringify(from)} is not one line, or makes a path of over ${MAX_PATH_LENGTH} characters`);
    return { copy: { from, to: attachedPath(files.at, post, names[index]) }, seen };
  });
}

/**
 * Refuses attachments that are not each a file in the post's own folder among its recipient's files,
 * as the recipient sees it (`attachmentPlan`). So no post points its recipient at any other path, and
 * one that waited while its recipient's folder was changed is refused rather than naming files that
 * are not there.
 *
 * @param {{ post: import('./ids.mjs').BoardId, files: import('./grants.mjs').FilesFolder | undefined, attachments: readonly string[] }} named
 * @throws {BoardRefusal} `no-attachments`
 */
export function refuseUnlessAttached({ post, files, attachments }) {
  const isAttached = (seen) => files !== undefined && isFileName(path.posix.basename(seen)) && seen === attachedPath(files.seen, post, path.posix.basename(seen));
  if (!attachments.every(isAttached)) throw new BoardRefusal('no-attachments', "a post's attachments are files in its own folder among its recipient's files, and the recipient's grants entry names no such folder, or another one");
}

/**
 * @param {unknown[]} paths
 * @returns {readonly string[]} a frozen copy of the attachments a post carries
 * @throws {BoardRefusal} `bad-record` for none, more than `MAX_ATTACHMENTS`, or anything but absolute paths
 */
export function checkedAttachments(paths) {
  if (paths.length === 0 || paths.length > MAX_ATTACHMENTS || !paths.every(isAbsolutePath)) {
    throw new BoardRefusal('bad-record', `a post's attachments are from 1 to ${MAX_ATTACHMENTS} absolute paths, each one line of at most ${MAX_PATH_LENGTH} characters`);
  }
  return Object.freeze([...paths]);
}

function attachedPath(folder, post, name) {
  return `${folder.endsWith('/') ? folder : `${folder}/`}${post}/${name}`;
}

function fileNameOf(file) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  if (!isFileName(name)) throw new BoardRefusal('bad-invocation', `${JSON.stringify(file)} names no file`);
  return name;
}

function isFileName(name) {
  return !NOT_A_FILE.includes(name);
}

/** The names, each after the first of its kind numbered from 2 on, compared as a file system that ignores letter case does. */
function distinctNames(names) {
  const taken = new Set();
  return names.map((name) => {
    const { name: stem, ext } = path.posix.parse(name);
    let free = name;
    for (let number = 2; taken.has(folded(free)); number += 1) free = `${stem}-${number}${ext}`;
    taken.add(folded(free));
    return free;
  });
}

function folded(name) {
  return name.normalize('NFC').toLowerCase();
}
