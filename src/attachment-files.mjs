import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, link, mkdir, open, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { syncFolder } from './local/files.mjs';
import { BoardRefusal } from './refusal.mjs';

/**
 * The modes of what is copied, whatever the umask and the file's own mode: its recipient may run as
 * another operating-system user. Who gets as far as reading it is for the member's folder to say.
 */
const [FOLDER_MODE, FILE_MODE] = [0o755, 0o644];

/**
 * Copies files into a member's folder, each whole and on disk once this resolves. A file already in
 * its place is left as it is, so one its recipient may have read never changes.
 *
 * @param {string} folder the member's folder for files, as this process reaches it
 * @param {{ from: string, to: string }[]} copies as `attachmentPlan` gives them, all into one folder
 * @throws {BoardRefusal} `bad-invocation` where one of the files is not there to be read, before any
 *   is copied; `no-attachments` where the folder is not there, or cannot be written; `id-reused` where
 *   a file is in its place already and is another
 */
export async function copyAttachments(folder, copies) {
  for (const { from } of copies) await refuseUnlessAFile(from);
  if (!(await isFolder(folder))) throw new BoardRefusal('no-attachments', `the recipient's folder for files, ${folder}, is not there on this machine`);
  try {
    const into = path.dirname(copies[0].to);
    if (await mkdir(into, { recursive: true }) !== undefined) await chmod(into, FOLDER_MODE);
    for (const copy of copies) await copyWhole(copy);
    await syncFolder(into);
    await syncFolder(folder);
  } catch (error) {
    if (error instanceof BoardRefusal) throw error;
    throw new BoardRefusal('no-attachments', `the files could not be copied to the recipient's folder for files, ${folder}: ${error.message}`);
  }
}

/** Copies one file beside its place and links it there, so its place never holds a part of it, nor a second file. */
async function copyWhole({ from, to }) {
  const beside = path.join(path.dirname(to), `.copying-${randomUUID()}`);
  try {
    await copyFile(from, beside);
    await chmod(beside, FILE_MODE);
    await syncFile(beside);
    await link(beside, to).catch(async (error) => {
      if (error.code !== 'EEXIST') throw error;
      if (await digestOf(beside) !== await digestOf(to)) throw new BoardRefusal('id-reused', `another file was sent as ${to} under this id; post under another id`);
    });
  } finally {
    await rm(beside, { force: true });
  }
}

async function refuseUnlessAFile(file) {
  const why = await stat(file).then((found) => (found.isFile() ? undefined : 'it is not a file'), (error) => error.message);
  if (why !== undefined) throw new BoardRefusal('bad-invocation', `${file} cannot be attached: ${why}`);
}

async function isFolder(folder) {
  return stat(folder).then((found) => found.isDirectory(), () => false);
}

async function syncFile(file) {
  const handle = await open(file, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function digestOf(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}
