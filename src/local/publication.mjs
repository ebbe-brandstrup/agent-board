import { randomBytes } from 'node:crypto';
import { readdir, readlink, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';
import { viewsFolder } from './board-folder.mjs';
import { writerInBoard, writerMakingAFolder } from './board-folders.mjs';
import { regularTextIfPresent, syncFolder, temporaryNameFor } from './files.mjs';
import { commitOwnedRecord, MAX_COMMIT_TRIES, readOwnedRecord, writeOnce, writeOver } from './owned-record.mjs';
import { makeRecordWhereThereIsNone } from './record-store.mjs';
import { entriesReplaced } from './thread-views.mjs';
import { headNames, readMark, threadEntryNames } from './view-reads.mjs';
import { markText, pageOf, publicationOf } from './view-publication.mjs';
import { badView, failedWriteComesTo, headsBefore, isReplacedBy, linkName, nextToCheck, parseMark, parsePage, unreadableView, describesTheRecord } from './views.mjs';

/**
 * The forwarder's publication of the record's views (`views.mjs`), which members read in place of
 * the record, and its check of them against the record.
 *
 * One rule writes every view: the views of a commit, as of a later commit or the same one, are made
 * equal to what the record gives (`commitMadeEqual`). A view that is not there is written, one whose
 * text is not the record's is written over, and one that is the record's is left as it is. The
 * publication applies the rule to each commit the mark does not cover and then moves the mark to it;
 * the check applies it to one commit the mark covers. Each write costs what the view it writes holds,
 * whatever the board's history, as the record answers a page of a source by key.
 *
 * The mark only moves forward. A lost or damaged mark is written again only once the views it will
 * cover are made equal, at the record's last commit, so a member is refused while it is lost and
 * never reads an older board.
 *
 * Views are written only while the record is held for writing (`whileHeld`), by the publication, the
 * check and the making of the record alike, each reading the mark and the record only once it holds
 * it. So one process at a time writes views, and always from the record as it is then, whatever the
 * forwarder lease says: a forwarder stopped part way through keeps its hold, and no other writes a
 * view until it goes on or has ended, so it never resumes over another's views. A forwarder that
 * finds the record held ends the earlier holders that may hold it (`earlierHoldersEnded`).
 *
 * The views can go away at any point of a write, as where a person or a cleanup tool removes their
 * folder. That is a view lost, not a fault that ends the forwarder: under the same hold every view is
 * set aside and published again from the record's first commit, as where the mark is lost
 * (`publishedAgainWhereLost`).
 *
 * Views published from the first commit are made in a folder under a name no reader looks for, mark
 * and all, and then take the views' name in one rename (`publishedFromTheFirst`). So what a member
 * reads under that name was put there whole: a view missing from it was taken out afterwards.
 */

/**
 * Publishes each commit the publication mark does not cover, oldest first. Before it writes any view
 * of a commit it says in the mark which commit it is publishing, with that commit's token; then it
 * writes the commit's file, synced, the links saying where each of its records sits, the pages that
 * hold its records, the heads of the members it touched, their entries of the threads it changed and its refusals; and then it moves the mark
 * to the commit. So a view names only a record whose commit file is in place, the mark covers a commit
 * only once every view of it is written, and every view past the mark is one of the commit the mark
 * says is being published. Once the mark covers a commit, each member's heads older than its head at
 * that commit are removed, as are its entries of a thread older than the one that counts there, as no reader through that mark reads them.
 *
 * The mark vouches, by the record's tokens, for every view there is (`describesTheRecord`), and the
 * views are trusted only under a mark that does. Under any other mark (one of another record, as where
 * an older copy of the record is put back under the views; a lost mark; a damaged one) nothing is
 * trusted: every view is set aside and the record is published again from its first commit, and the
 * mark is written once, at the last commit, after every view it covers, before the views take their
 * place. A member's read is refused until they have. A member reads the views as they are until a forwarder's first pass sees
 * the mark, so between another record being put in place and that pass it can read the views of the
 * one before (`TECH_DEBT.md`).
 *
 * Every folder an entry lands in is synced before the mark is written, so every entry the mark
 * covers is on disk before the mark is. The publication makes no board folder: on a board whose
 * folder is gone it is refused `no-board`.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {import('./record-reads.mjs').RecordStore} record the record, open for writing
 * @param {{ now: () => number, progressed?: () => Promise<void>, syncFolder?: (folder: string) => Promise<void> }} options
 *   the clock that stamps the writes' temporaries; `progressed`, called after each write and each read
 *   of the record, as a forwarder's pass reports its progress; and `syncFolder`, as `writerInBoard`
 *   takes it, which a case passes to observe the syncs
 * @returns {Promise<{ commit: number, token?: string, board?: string }>} the mark it leaves
 * @throws {import('./record-hold.mjs').RecordUnavailable} where another connection holds the record,
 *   no view written
 * @throws {BoardRefusal} `bad-record` where a view of the board cannot be read by this process, or a
 *   view could not be written in `MAX_COMMIT_TRIES` tries, or the views were taken away under each of
 *   as many; `no-board` where the board folder is gone
 */
export async function publish(folder, record, options) {
  return record.whileHeld(() => publishedWhileHeld(folder, record, options));
}

async function publishedWhileHeld(folder, record, options) {
  return publishedAgainWhereLost(folder, (being) => publishedFromTheMark(folder, record, being, options), (being) => publishedFromTheFirst(folder, record, being, options));
}

async function publishedFromTheMark(folder, record, being, options) {
  const mark = await markAsWritten(folder);
  if (mark === undefined || !describesTheRecord(mark, record.commitToken)) return publishedFromTheFirst(folder, record, being, options);
  const views = viewsOf(folder, record, options);
  const last = record.commitNumber();
  for (let commit = mark.commit + 1; commit <= last; commit += 1) await views.commitPublished(commit);
  return markOf(record, Math.max(mark.commit, last));
}

/**
 * Publishes every commit in the views folder `being`, which takes the views' place in one rename once
 * its mark is written. The views there are set aside before, as they are lost in part, or another
 * record's, or without a mark, and a member is refused rather than answered from them. One rename
 * takes a name nothing holds, so whatever came to the views' place meanwhile is set aside first.
 */
async function publishedFromTheFirst(folder, record, being, { now, progressed = async () => {}, syncFolder: sync = syncFolder }) {
  const last = record.commitNumber();
  await setAside(folder);
  await progressed();
  await viewsLeftRemoved(folder, progressed);
  const writer = writerMakingAFolder(folder.root, being.root, { staging: being.staging, syncFolder: sync });
  const views = viewsWrittenBy(writer, { ...folder, views: being }, record, { now, progressed });
  const touched = [];
  for (let commit = 1; commit <= last; commit += 1) touched.push(...(await views.commitMadeEqual(commit, last)).touched);
  await views.markMade(last, touched);
  await setAside(folder);
  await rename(being.root, folder.views.root);
  await sync(folder.root);
  await progressed();
  return markOf(record, last);
}

/** Renames the views aside in one step, so members are refused from then on rather than reading part of them. Views are only ever derived from a record, so nothing is lost. */
async function setAside(folder) {
  try {
    await rename(folder.views.root, path.join(folder.root, `${SET_ASIDE}${nameOfItsOwn()}`));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

/**
 * Removes every views folder the board no longer reads or never came to: those set aside, and those
 * a forwarder ended part way was making. Only for whoever holds the record for writing, as no other
 * process makes views then.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {() => Promise<void>} progressed called after each entry removed
 */
async function viewsLeftRemoved(folder, progressed) {
  for (const name of await namesInFolder(folder.root)) if ([SET_ASIDE, BEING_MADE].some((prefix) => name.startsWith(prefix))) await removedWithProgress(path.join(folder.root, name), progressed);
}

/**
 * Removes what `viewsLeftRemoved` does, for a forwarder that has just taken the board over from one
 * that may have ended part way through a publication. It comes before the first decision, which needs
 * room on the disk these may be filling.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {import('./record-reads.mjs').RecordStore} record the record, open for writing
 * @param {{ progressed: () => Promise<void> }} options
 * @throws {import('./record-hold.mjs').RecordUnavailable} where another connection holds the record, nothing removed
 */
export async function viewsLeftByOthersRemoved(folder, record, { progressed }) {
  await record.whileHeld(() => viewsLeftRemoved(folder, progressed));
}

/**
 * What `write` gives; or, where the views were taken away under it (`failedWriteComesTo`), what
 * `publishAgain` gives, tried again where they are taken away under it too. Each is given the views
 * folder a publication from the first commit is made in.
 *
 * Where the system refused the work, as on a full disk, the views being made and those set aside are
 * removed first, so they do not hold the space the board needs to go on, and the failure is thrown whether
 * or not they could be. No progress is reported meanwhile, as renewing the lease can fail for the same
 * want of space. A forwarder asked to stop, or killed, leaves them to the next one
 * (`viewsLeftByOthersRemoved`), so that its stop does not wait for them.
 *
 * @throws {BoardRefusal} `bad-record` where the views were taken away under each of `MAX_COMMIT_TRIES` writes in a row
 */
async function publishedAgainWhereLost(folder, write, publishAgain) {
  const { root } = folder.views;
  const being = viewsFolder(path.join(folder.root, `${BEING_MADE}${nameOfItsOwn()}`));
  for (let tries = 1; ; tries += 1) {
    try {
      return await (tries === 1 ? write(being) : publishAgain(being));
    } catch (error) {
      const comesTo = failedWriteComesTo(error, { roots: [root, being.root], tries, most: MAX_COMMIT_TRIES });
      if (comesTo !== 'publish-again' && error?.syscall !== undefined) await viewsLeftRemoved(folder, async () => {}).catch(() => {});
      if (comesTo === 'not-a-loss') throw error;
      if (comesTo === 'kept-away') throw new BoardRefusal('bad-record', `the board's views in ${root} were taken away under each of ${tries} tries to write them, so something outside the board keeps removing or replacing them; the board's record still holds every message, and a forwarder publishes the views again once they are left alone. The last try failed with: ${error.message}`);
    }
  }
}

/** A commit of the record's history, with the record's token for it. */
const tokened = (record, commit) => ({ commit, token: record.commitToken(commit) });

/** The mark naming `commit` of the record's history. */
const markOf = (record, commit) => ({ ...tokened(record, commit), board: record.commitToken(0) });

/**
 * Makes the board's record where there is none, published as `publish` publishes before the record is
 * there (`makeRecordWhereThereIsNone`). The record is made with a token of its own, which no mark
 * already there gives, so the publication sets aside whatever views are there, whatever mark is with
 * them or none, and writes a mark naming the record's commit 0 by that token. So a board whose record
 * holds anything has had its mark written, and one whose mark is not there has lost it, which a
 * member's read refuses rather than answering as an empty board. A forwarder stopped before then
 * leaves an empty file, which is no record: the next makes it.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {{ clock: import('../system-clock.mjs').Clock, progressed?: () => Promise<void> }} options
 *   the clock that stamps the writes' temporaries, and `progressed` as `publish` takes it
 * @throws {import('./record-hold.mjs').RecordUnavailable} where another connection holds the record
 * @throws {BoardRefusal} as `publish` refuses
 */
export async function recordMadeWhereThereIsNone(folder, { clock, progressed }) {
  await makeRecordWhereThereIsNone(folder.record, (record) => publishedWhileHeld(folder, record, { now: clock.now, progressed }));
}

/**
 * Checks the views of the commit after the one checked last, as `nextToCheck` takes them from the
 * mark down, against the record, and makes each equal to what the record gives as of the mark
 * (`commitMadeEqual`): the commit's file, the links of its records, its refusals, the heads it wrote
 * that are still their members' heads at the mark, and the pages that hold its records. A view that
 * is the record's is left as it is, so nothing is written or synced for a commit whose views are
 * whole. Where the mark or a folder of the views is lost, every view is published again
 * (`publishedAgainWhereLost`), which checks every commit.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {import('./record-reads.mjs').RecordStore} record the record, open for writing
 * @param {number | undefined} previous the commit checked last, undefined for none
 * @param {{ now: () => number, progressed?: () => Promise<void>, syncFolder?: (folder: string) => Promise<void> }} options as `publish` takes them
 * @returns {Promise<number | undefined>} the commit it checked; `previous` where the mark covers none
 * @throws {import('./record-hold.mjs').RecordUnavailable} as `publish` throws it
 * @throws {BoardRefusal} as `publish` refuses
 */
export async function checkNext(folder, record, previous, options) {
  return record.whileHeld(() => nextCheckedWhileHeld(folder, record, previous, options));
}

async function nextCheckedWhileHeld(folder, record, previous, options) {
  const views = viewsOf(folder, record, options);
  const checked = async () => {
    const { commit: mark } = await readMark(folder);
    const commit = nextToCheck(previous, mark);
    if (commit === 0) return previous;
    await views.commitMadeEqual(commit, mark);
    return commit;
  };
  const allPublished = async (being) => (await publishedFromTheFirst(folder, record, being, options)).commit || undefined;
  return publishedAgainWhereLost(folder, checked, allPublished);
}

/**
 * The views of a board as the forwarder writes them, each made equal to what the record gives.
 */
function viewsOf(folder, record, { now, progressed = async () => {}, syncFolder: sync }) {
  return viewsWrittenBy(writerInBoard(folder.root, folder.views.staging, { syncFolder: sync, makesNoBoard: true }), folder, record, { now, progressed });
}

function viewsWrittenBy(writer, folder, record, { now, progressed }) {
  const made = async (work) => {
    const wrote = await work();
    await progressed();
    return wrote;
  };
  const markWritten = async (commit, touched, { overTheOneThere }) => {
    await made(() => ownedViewWritten(writer, folder.views.mark, { commit, text: markText(markOf(record, commit)) }, now, { overTheOneThere }));
    for (const member of touched) await made(() => olderViewsRemoved(folder, member, commit));
  };
  /**
   * Makes the views of `commit` equal to what the record gives as of `asOf`: its file, its links, the
   * pages holding its records, as of `asOf`, the heads it wrote that are still their members' at
   * `asOf`, the entries of the threads it changed last by `asOf`, the posts it put in a thread, and its
   * refusals. Resolves to the members whose heads or threads it wrote.
   */
  const commitMadeEqual = async (commit, asOf) => {
    const rows = await record.publication(commit, { headsAsOf: asOf });
    await progressed();
    const plan = publicationOf(rows);
    let linksMade = false;
    await made(() => fileWrittenAs(writer, folder.views.commit(commit), plan.commit.text, now));
    if (plan.links.length > 0) {
      await writer.makeFolder(folder.views.links);
      for (const { name, target } of plan.links) if (await made(() => linkWrittenAs(writer, path.join(folder.views.links, name), target, now))) linksMade = true;
      if (linksMade) await made(() => writer.syncFolder(folder.views.links));
    }
    for (const { source, page } of plan.pages) await made(() => pageMadeEqual(source, page, asOf, plan.pointers));
    for (const { member, text } of plan.heads) await made(() => fileWrittenAs(writer, path.join(folder.views.heads(member), String(commit)), text, now));
    for (const { thread, name } of plan.joined) await made(() => fileWrittenAs(writer, path.join(folder.views.thread(thread), name), '', now));
    for (const { member, name, text } of plan.threads) await made(() => fileWrittenAs(writer, path.join(folder.views.threads(member), name), text, now));
    for (const { owner, request, text } of plan.refusals) await made(() => fileWrittenAs(writer, folder.views.refusal(owner, request), text, now));
    return { touched: membersOf([...plan.heads, ...plan.threads]) };
  };
  /**
   * Makes page `page` of `source` equal to what the record gives as of `asOf`. Each record's pointer
   * says where its commit's file holds it: from `pointers` for the commit being written, from the page
   * on disk where that points at the same record of the same commit, and otherwise from that commit's
   * records, read once for the page whatever number of its records the page holds, with progress
   * reported after each read.
   */
  const pageMadeEqual = async (source, page, asOf, pointers) => {
    const records = record.sourcePage(source, page, asOf);
    await progressed();
    if (records.length === 0) return false;
    const place = path.join(folder.views.source(source), String(records[0].seq));
    const onDisk = pointersIn(await readOwnedRecord(place));
    const commitsRead = new Map();
    const pointerOf = async ({ seq, id, kind, commit }) => {
      const name = linkName(id, kind);
      const known = pointers.get(name) ?? onDisk.get(`${seq} ${name} ${commit}`);
      if (known?.commit === commit) return known;
      if (!commitsRead.has(commit)) {
        commitsRead.set(commit, publicationOf(await record.publication(commit, { headsAsOf: 0 })).pointers);
        await progressed();
      }
      return commitsRead.get(commit).get(name);
    };
    const entries = [];
    for (const each of records) entries.push({ ...each, ...await pointerOf(each) });
    return ownedViewWritten(writer, place, { commit: asOf, text: pageOf(entries).text }, now);
  };
  return {
    commitMadeEqual,
    /** Writes the mark where there is none, once every view it covers is written. */
    markMade: (commit, touched) => markWritten(commit, touched, { overTheOneThere: false }),
    /**
     * Publishes the commit after the mark. The mark is written only over the one there, which vouches
     * for the views before the commit: a mark lost meanwhile may have taken those with it.
     */
    commitPublished: async (commit) => {
      await made(() => ownedViewWritten(writer, folder.views.mark, { commit: commit - 1, text: markText({ ...markOf(record, commit - 1), next: tokened(record, commit) }) }, now, { overTheOneThere: true }));
      const { touched } = await commitMadeEqual(commit, commit);
      await markWritten(commit, touched, { overTheOneThere: true });
    },
  };
}

/** What a views folder set aside is named by, in the board folder, before the part that makes it its own. */
const SET_ASIDE = '.views-set-aside-';
/** What a views folder being made is named by, in the board folder, until it takes the views' place. */
const BEING_MADE = '.views-being-made-';
const nameOfItsOwn = () => randomBytes(8).toString('hex');

/** Removes a folder and what it holds, an entry at a time, reporting progress after each. */
async function removedWithProgress(place, progressed) {
  for (const entry of await readdir(place, { withFileTypes: true }).catch(() => [])) {
    const inside = path.join(place, entry.name);
    if (entry.isDirectory()) await removedWithProgress(inside, progressed);
    else await rm(inside, { force: true });
    await progressed();
  }
  await rm(place, { recursive: true, force: true });
}

async function namesInFolder(place) {
  try {
    return await readdir(place);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error?.code)) return [];
    throw error;
  }
}

/** The pointers a page's version holds, by record and commit; none where it holds no page. */
function pointersIn({ text, damaged }) {
  if (text === undefined || damaged !== undefined) return new Map();
  try {
    return new Map(parsePage(text).entries.map(({ seq, id, kind, commit, at, length }) => [`${seq} ${linkName(id, kind)} ${commit}`, { commit, at, length }]));
  } catch (error) {
    if (error instanceof BoardRefusal) return new Map();
    throw error;
  }
}

/**
 * The mark as `parseMark` gives it; undefined where it is lost or damaged:
 * where its place holds no mark, no whole version, or text that is no mark.
 *
 * @throws {BoardRefusal} `bad-record` where this process may not read it
 */
async function markAsWritten(folder) {
  const { text, damaged, unreadable } = await readOwnedRecord(folder.views.mark);
  if (unreadable !== undefined) throw unreadableView(`${folder.views.mark}: ${unreadable}`);
  if (text === undefined || damaged !== undefined) return undefined;
  return markOrUndefined(text);
}

function markOrUndefined(text) {
  try {
    return parseMark(text);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/**
 * Makes the owned view at `place` (a page or the mark) `view`, where `isReplacedBy` says the view
 * there is replaced by it. A place that holds no whole version is removed and written again. With
 * `overTheOneThere`, it is written only over a view that is there.
 *
 * @returns {Promise<boolean>} whether it wrote the view
 * @throws {BoardRefusal} `bad-record` where this process may not read the place, or the view could not
 *   be written in `MAX_COMMIT_TRIES` tries, or none is there with `overTheOneThere`
 */
async function ownedViewWritten(writer, place, view, now, { overTheOneThere = false } = {}) {
  for (let tries = 0; tries < MAX_COMMIT_TRIES; tries += 1) {
    const { text, version, damaged, unreadable } = await readOwnedRecord(place);
    if (unreadable !== undefined) throw unreadableView(`${place}: ${unreadable}`);
    if (damaged !== undefined) {
      await rm(place, { recursive: true, force: true });
      continue;
    }
    if (text === undefined && overTheOneThere) throw badView(`${place} is not there to be written over`);
    if (!isReplacedBy(text, view)) return false;
    if (await commitOwnedRecord(writer, place, version, view.text, now)) return true;
  }
  throw badView(`${place} was replaced by another writer under each of ${MAX_COMMIT_TRIES} tries`);
}

/**
 * Makes the file `file` hold `text`: written where it is not there, written over where it holds
 * other text, and left where it holds `text`.
 *
 * @returns {Promise<boolean>} whether it wrote the file
 */
async function fileWrittenAs(writer, file, text, now) {
  const there = await regularTextIfPresent(file);
  if (there?.text === text) return false;
  if (there === undefined && (await writeOnce(writer, file, text, now))) return true;
  await writeOver(writer, file, text, now);
  return true;
}

/**
 * Makes the link `link` say `target`: made where it is not there, made over where it says another or
 * is not a link, and left where it says `target`. Its folder is made and synced by the caller.
 *
 * @returns {Promise<boolean>} whether it made the link
 */
async function linkWrittenAs(writer, link, target, now) {
  const there = await linkTarget(link);
  if (there === target) return false;
  if (there === undefined) {
    try {
      await symlink(target, link);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  await writer.makeFolder(writer.staging);
  const temporary = path.join(writer.staging, temporaryNameFor(path.basename(link), now()));
  await symlink(target, temporary);
  await rename(temporary, link);
  return true;
}

/** What the link says; undefined where there is none, and null where something that is not a link is there. */
async function linkTarget(link) {
  try {
    return await readlink(link);
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    if (error?.code === 'EINVAL') return null;
    throw error;
  }
}

/** Each member among `views`, once. */
const membersOf = (views) => [...new Map(views.map(({ member }) => [member.toString(), member])).values()];

/** Removes the member's heads and its entries of threads that no reader as of `commit` or later reads. @returns {Promise<boolean>} whether it removed any */
async function olderViewsRemoved(folder, member, commit) {
  const older = [
    ...headsBefore(await headNames(folder, member), commit).map((name) => path.join(folder.views.heads(member), name)),
    ...entriesReplaced(await threadEntryNames(folder, member), commit).map((name) => path.join(folder.views.threads(member), name)),
  ];
  for (const view of older) await rm(view, { force: true });
  return older.length > 0;
}
