import { rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { writerInBoard } from './board-folders.mjs';
import { commitOwnedRecord, MAX_COMMIT_TRIES, readOwnedRecord, writeOnce } from './owned-record.mjs';
import { headNames, readLastPage, readMark } from './view-reads.mjs';
import { badView, headsBefore, isLaterThan, publicationOf, sourcesOf } from './views.mjs';

/**
 * The forwarder's publication of the record's views (`views.mjs`), which members read in place of
 * the record. It publishes each commit the publication mark does not cover, oldest first, from what
 * that commit changed (the record's `publication`), and moves the mark to it once every view of it
 * is written: its commit file, synced, then the links saying where each of its records sits, the
 * pages, the heads of the members it touched, the refusals it recorded, and the mark. So a view
 * names only a record whose commit file is in place, and the mark covers a commit only once every
 * view of it is written. Every view of a commit is a function of the record at that commit, so a
 * publication stopped part way through and made again, by this forwarder or another, writes the
 * same views. A commit file, a link, a head and a refusal are written once; a page and the mark are
 * replaced only by one from a later commit. Once the mark covers a commit, each member's heads
 * older than its head at that commit are removed, as no reader through that mark reads them.
 *
 * Every folder an entry lands in is synced before the mark is written: the commit file's, the
 * links' once all are written, and each page's, head's and refusal's as it is written, so every
 * entry the mark covers is on disk before the mark is.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {{ commitNumber: () => number, publication: (commit: number) => import('./record-store.mjs').PublishedCommit }} record
 *   the record, open for writing
 * @param {{ now: () => number, progressed?: () => Promise<void>, syncFolder?: (folder: string) => Promise<void> }} options
 *   the clock that stamps the writes' temporaries; `progressed`, called after each write, as a
 *   forwarder's pass reports its progress; and `syncFolder`, as `writerInBoard` takes it, which a
 *   case passes to observe the syncs
 * @returns {Promise<boolean>} whether it published a commit
 * @throws {import('./record-store.mjs').RecordUnavailable} where the record cannot be read now
 * @throws {import('../refusal.mjs').BoardRefusal} `bad-record` where a view it reads or replaces holds
 *   what the forwarder did not publish, or a view could not be written in `MAX_COMMIT_TRIES` tries
 */
export async function publish(folder, record, { now, progressed = async () => {}, syncFolder }) {
  const writer = writerInBoard(folder.root, folder.views.staging, { syncFolder });
  const last = record.commitNumber();
  const first = (await readMark(folder)).commit + 1;
  for (let commit = first; commit <= last; commit += 1) await publishCommit(folder, writer, record.publication(commit), { now, progressed });
  return first <= last;
}

async function publishCommit(folder, writer, rows, { now, progressed }) {
  const plan = publicationOf(rows, await lastPagesOf(folder, rows));
  const written = async (work) => {
    await work();
    await progressed();
  };
  if (plan.links.length > 0) {
    await written(() => writeOnce(writer, folder.views.commit(rows.commit), plan.commit.text, now));
    await linked(writer, folder.views.links, plan.links, progressed);
  }
  for (const { source, first, text } of plan.pages) await written(() => replacedByLater(writer, path.join(folder.views.source(source), String(first)), rows.commit, text, now));
  for (const { member, text } of plan.heads) await written(() => writeOnce(writer, path.join(folder.views.heads(member), String(rows.commit)), text, now));
  for (const { owner, request, text } of plan.refusals) await written(() => writeOnce(writer, folder.views.refusal(owner, request), text, now));
  await written(() => replacedByLater(writer, folder.views.mark, rows.commit, plan.mark, now));
  for (const { member } of plan.heads) await written(() => olderHeadsRemoved(folder, member, rows.commit));
}

/** Writes each link in `links`, leaving one already there as it is, and syncs their folder once all are written. */
async function linked(writer, folder, links, progressed) {
  await writer.makeFolder(folder);
  for (const { name, target } of links) {
    try {
      await symlink(target, path.join(folder, name));
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    await progressed();
  }
  await writer.syncFolder(folder);
  await progressed();
}

/** Commits `text` as the view at `place`, unless the view there is from `commit` or a later one. */
async function replacedByLater(writer, place, commit, text, now) {
  for (let tries = 0; tries < MAX_COMMIT_TRIES; tries += 1) {
    const { text: written, version, damaged } = await readOwnedRecord(place);
    if (damaged !== undefined) throw badView(`${place} holds no whole version: ${damaged}`);
    if (!isLaterThan(written, commit)) return;
    if (await commitOwnedRecord(writer, place, version, text, now)) return;
  }
  throw badView(`${place} was replaced by another writer under each of ${MAX_COMMIT_TRIES} tries`);
}

/** The last page of each source the commit's records belong to, by its key; undefined for a source with none. */
async function lastPagesOf(folder, rows) {
  const pages = new Map();
  for (const { key, source } of sourcesOf([...rows.posts, ...rows.facts])) pages.set(key, await readLastPage(folder, source));
  return pages;
}

async function olderHeadsRemoved(folder, member, commit) {
  for (const name of headsBefore(await headNames(folder, member), commit)) await rm(path.join(folder.views.heads(member), name), { force: true });
}
