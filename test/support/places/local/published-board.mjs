import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { recordMadeWhereThereIsNone } from '../../../../src/local/publication.mjs';
import { loadSqlite } from '../../../../src/local/sqlite.mjs';
import { openRecordForWriting } from '../../../../src/local/record-store.mjs';
import { readViews } from '../../../../src/local/view-reads.mjs';
import { BoardId } from '../../../../src/ids.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { newFact, newPost } from '../../../../src/records.mjs';
import { BoardRefusal } from '../../../../src/refusal.mjs';
import { virtualClock } from '../../values/clock.mjs';
import { scratchFolders } from '../scratch.mjs';

/** The boards, reads and views the local publication cases share. */

const newScratch = scratchFolders('board-publication-');
export const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
export const [FIRST, SECOND, THIRD] = ['01KCB6Y0P0000000000000000A', '01KCB6Y0P0000000000000000B', '01KCB6Y0P0000000000000000C'].map((id) => BoardId.parse(id));
export const AT = '2026-12-13T10:00:00.000Z';
/** The time a publication stamps its temporaries with, as its `now`; no case here meets a stale one. */
export const publicationStamp = () => 1_796_724_000_000;
export const CRITICS_POSTS = { records: 'posts', of: 'recipient', member: critic };

export const { DatabaseSync } = await loadSqlite();
export const postOf = (id, text, { from = builder, to = critic, thread } = {}) => ({ outcome: 'recorded', records: [newPost({ id, from, to, text, verifiedBy: 'grants-alone', thread, at: AT, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: from, at: AT })] });

/** A board whose record holds, at commit 1, one post from the builder to the critic, with its delivered fact, and no views. */
export async function boardWithOnePost() {
  const root = path.join(await newScratch(), 'board');
  await mkdir(root);
  const folder = boardFolder(root);
  await recordMadeWhereThereIsNone(folder, { clock: virtualClock() });
  const record = openRecordForWriting(folder.record, { clock: virtualClock() });
  await record.decide(() => postOf(FIRST, 'published'));
  return { folder, record };
}

/** What a member reads of the board through the mark now: the first post, its delivered fact, the critic's unread the posts to the critic, and the critic's threads. */
export async function readByAMember(folder) {
  return readViews(folder, async (views) => {
    const message = await views.message(FIRST);
    return {
      post: message.post()?.text,
      delivered: message.facts().delivered,
      unread: (await views.head(critic)).unread,
      received: (await views.recordsAfter(CRITICS_POSTS, 0, 10)).map(({ record }) => record.text),
      threads: (await views.threadEntries(critic)).map(({ label }) => label.id),
    };
  });
}
export const ALL_OF_IT = { post: 'published', delivered: AT, unread: [FIRST.toString()], received: ['published'], threads: [FIRST.toString()] };

export const isThere = (file) => stat(file).then(() => true, () => false);
export const namesIn = (folder) => readdir(folder).catch(() => []);

/** The file the owned view at `place` holds its current version in. */
export async function versionFileOf(place) {
  const [version] = (await namesIn(place)).filter((name) => /^\d+$/.test(name));
  const [file] = (await namesIn(path.join(place, version))).filter((name) => name.endsWith('.json'));
  return path.join(place, version, file);
}
export const garbled = async (file) => writeFile(file, 'garbage');
export const criticsFirstPage = (folder) => path.join(folder.views.source(CRITICS_POSTS), String(1));

export const criticsHead = (folder) => path.join(folder.views.heads(critic), '1');
export const firstsPostLink = (folder) => path.join(folder.views.links, `${FIRST}.post`);
/** The ids a listen as the critic is handed now, or that the read was refused. */
export const criticsUnacknowledged = (folder) => readViews(folder, async (views) => ({ mark: views.mark.commit, unacknowledged: (await views.head(critic)).unacknowledged }))
  .catch((error) => (error instanceof BoardRefusal && error.code === 'bad-record' ? 'refused' : Promise.reject(error)));
