import { constants } from 'node:fs';
import { open, readdir, readlink, stat } from 'node:fs/promises';
import path from 'node:path';
import { BoardId } from '../ids.mjs';
import { parseThread } from '../thread-listing.mjs';
import { isStandIn, unreadableMessage } from '../unreadable.mjs';
import { holdsBytes, isUnreadable, regularTextIfPresent } from './files.mjs';
import { readWholeOwnedRecord } from './owned-record.mjs';
import { entriesAt, hasEntryOnlyPast, placedPosts } from './thread-views.mjs';
import { entriesAfter, lookUpOf, publishedMessage, refusalIn } from './view-answers.mjs';
import { asView, badView, commitLine, headAt, isHeldUnread, linkName, NO_HEAD, NO_MARK, parseHead, parseMark, parsePage, parsePointer, parseRefusal, pagesFrom, recordInLine, RECORD_KINDS, standInNamed, tokenInLine, unreadableView, ViewNotRead } from './views.mjs';

/**
 * Every read of the local board's views (`views.mjs`), by a member and by the forwarder's
 * publication alike, never of the record. Each read lists folders, reads links and files, and holds
 * nothing another process waits on, so a reader stopped part way through one holds back no commit
 * and no publication. A record is read from its commit file as its line alone, where a link or a
 * page says it sits. A view the forwarder did not publish is refused `bad-record`, and a board
 * nothing has been published for reads as a board that holds nothing. A view lost below the mark is
 * refused too, where the views show it was there: a mark lost while the record is there, a member's
 * head lost while its pages hold a post to it, and a message whose post is not linked while a view
 * the read goes by lists it (`messageListed`). The forwarder publishes each again from the record. A
 * record the forwarder itself could not read is none of these: its message's stand-in is published in
 * its place and read as it.
 *
 * Each takes the board folder as `boardFolder` gives it.
 */

/** A view removed under a read, as a member's head by a publication that moved the mark since, or views put in place under one that began with none: the read starts again. */
class ViewRemoved extends Error {}

/**
 * Runs `read` on the views as of one mark, read when it starts, so everything it reads is the board
 * at that one commit: a message, a page's pointer and a refusal count only where the mark covers
 * the commit they were published from, and a member's head is its head as of the mark. Where a
 * publication removed a head or a thread's entry it needed, `read` runs again through the mark as it then stands. Each
 * time it runs again follows a publication that moved the mark past the view it read, so it runs
 * again only as often as the forwarder publishes for that member while it reads, and is not bounded
 * by a count it could run out of.
 *
 * It runs again too where the views folder is not the one it began in, as where the forwarder set the
 * views aside or put others in their place: such a read can miss a view in the one and find nothing
 * where the other is not there yet. What it came to then is neither given nor thrown, whatever it is,
 * as a refusal can rest on what the read missed as an answer can. So what is given or thrown is of one views
 * folder, which the forwarder put in place whole (`publication.mjs`): what it finds missing was taken
 * out by something else, or was never there. A read that begins with no views folder is of none: where
 * it meets a mark, a folder came to be there since, and it starts again.
 *
 * @template T
 * @param {object} folder
 * @param {(views: ViewsAtMark) => Promise<T>} read which only reads
 * @param {{ afterListing?: () => Promise<void> }} [options] `afterListing` runs between a read's
 *   listing of the member's heads, or of its entries of threads, and its read of those it chose, for a case
 *   to change them there
 * @returns {Promise<T>}
 * @throws what `read` throws, and `bad-record` for a view the forwarder did not
 *   publish, as a head removed while the mark stayed where it was
 */
export async function readViews(folder, read, { afterListing = async () => {} } = {}) {
  for (;;) {
    const began = await folderThere(folder.views.root);
    const { startsAgain, comesTo } = await outcomeOf(async () => {
      const mark = await readMark(folder);
      if (began === undefined && mark !== NO_MARK) throw new ViewRemoved();
      return read(viewsAt(folder, mark, afterListing));
    });
    if (!startsAgain && (await folderThere(folder.views.root)) === began) return comesTo();
  }
}

/** What a read of the views came to: `comesTo`, which gives its answer or throws its failure, or that it `startsAgain`. */
async function outcomeOf(read) {
  try {
    const answer = await read();
    return { comesTo: () => answer };
  } catch (error) {
    if (error instanceof ViewRemoved) return { startsAgain: true };
    return { comesTo: () => { throw error; } };
  }
}

/** Which folder is at `place`, told from any other that comes to be there: when it was made too, as a file system may give a new folder the number of one removed. Undefined where none is there, or none this process may look at, which the read itself refuses. */
async function folderThere(place) {
  try {
    const { dev, ino, birthtimeNs } = await stat(place, { bigint: true });
    return `${dev} ${ino} ${birthtimeNs}`;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error?.code) || isUnreadable(error)) return undefined;
    throw error;
  }
}

/**
 * What `read` gives, or `otherwise` where a view it reads is lost or damaged (`ViewNotRead`). Only a
 * read on the way to writing a request, or one that waits for the forwarder's decision, takes it so:
 * the forwarder decides from the record and publishes the view again, so such a read writes its
 * request and waits, rather than refusing a request the forwarder could decide. A message the board's
 * record holds and cannot be read for is no such view: waiting gives nothing more of it, so what
 * says it cannot be read is thrown as it is.
 */
export async function unlessTheViewsCannotBeRead(read, otherwise) {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ViewNotRead) return otherwise;
    throw error;
  }
}

/**
 * @typedef {object} ViewsAtMark the views as of one mark
 * @property {{ commit: number, token?: string, board?: string }} mark the commit they are of, its token and the board, both undefined
 *   where nothing is published
 * @property {(through: { commit: number, token: string }) => Promise<boolean>} isOfThisHistory whether the mark covers the
 *   commit, and the record made it with that token
 * @property {(member: object) => Promise<typeof NO_HEAD>} head the member's head as of the mark
 * @property {(id: object, kinds?: readonly string[]) => Promise<ReturnType<typeof publishedMessage>>} message
 *   the message as `publishedMessage` gives it, of its records of `kinds` alone, every record of it where not given
 * @property {(id: object) => Promise<ReturnType<typeof publishedMessage>>} messageListed the message as `message`
 *   gives it whole, for one a view of the mark lists: refused `bad-record` where its post's link is lost,
 *   rather than answered as a message the board does not hold
 * @property {(member: object, id: object, kinds?: readonly string[]) => Promise<ReturnType<typeof publishedMessage>>} messageAsSeenBy
 *   the message as `messageListed` gives it where the member's head lists it, and as `message` does otherwise
 * @property {(member: object) => Promise<object[]>} idsReceivedBy the ids of every post to the member, in record order
 * @property {(member: object) => Promise<{ name: string, label: import('../thread-listing.mjs').ThreadLabel }[]>} threadEntries the
 *   member's entry of each thread as of the mark, by its name alone
 * @property {(member: object, name: string) => Promise<import('../threads.mjs').Thread>} thread what the entry of that name holds
 * @property {(thread: object) => Promise<object[]>} postsEverIn the ids of the posts that were ever in the thread, in the
 *   record's order; one the mark does not cover yet is a message the views do not show
 * @property {(member: object, name: string) => Promise<import('../refusal.mjs').BoardRefusal | undefined>} refusal the refusal of
 *   the member's request of that name
 * @property {(source: { records: 'posts' | 'facts', of: 'sender' | 'recipient', member: object }, after: number, limit: number) => Promise<{ seq: number, record: object }[]>} recordsAfter
 *   at most `limit` records of one source recorded after its place `after`, each with its place, in
 *   record order, one the record cannot be read for as its message's stand-in: the posts the member sent or received, or the facts about them
 */
function viewsAt(folder, mark, afterListing) {
  const head = (member) => headAtMark(folder, member, mark, afterListing);
  const message = async (id, kinds) => publishedMessage(await messageFiles(folder, id.toString(), kinds), mark);
  /** The message as `message` gives it, refused where it has no post while a view lists it: the forwarder writes no such view, so the post's link is lost. */
  const messageUnlessLost = async (id, { kinds, isListed }) => {
    const read = await message(id, kinds);
    if (read.address === undefined && await isListed()) throw badView(`a view lists ${id}, whose post is not linked`);
    return read;
  };
  return {
    mark,
    isOfThisHistory: async (through) => through.commit <= mark.commit && await tokenOfCommit(folder, through) === through.token,
    head,
    message,
    messageAsSeenBy: (member, id, kinds) => messageUnlessLost(id, { kinds, isListed: async () => listsAsItsOwn(await head(member), id.toString()) }),
    messageListed: (id) => messageUnlessLost(id, { isListed: () => true }),
    idsReceivedBy: async (member) => (await pointersAfter(folder, { records: 'posts', of: 'recipient', member }, { after: 0, limit: Infinity, mark })).map(({ id }) => asView(() => BoardId.parse(id), 'a page names a message by its id')),
    refusal: async (member, name) => refusalIn(await refusalView(folder, member, name), mark),
    threadEntries: (member) => threadEntriesAtMark(folder, member, mark, afterListing),
    thread: (member, name) => threadOfEntry(folder, member, name, mark),
    postsEverIn: async (thread) => placedPosts(await namesIn(folder.views.thread(thread))),
    recordsAfter: (source, after, limit) => recordsAfter(folder, source, { after, limit, mark }),
  };
}

const listsAsItsOwn = ({ unread, unacknowledged }, id) => unread.includes(id) || unacknowledged.includes(id);

/**
 * The board's record as a decision about the member's own requests reads it (`lookUpOf`), read
 * through one mark: the messages `ids` names, the member's head, and the refusals of its requests
 * `names` names.
 *
 * @param {{ names: string[], ids: object[] }} asked
 */
export async function readLookUp(folder, member, { names, ids }) {
  return readViews(folder, async (views) => {
    const head = await views.head(member);
    const messages = new Map();
    for (const id of ids) messages.set(id.toString(), await views.message(id));
    const refusals = new Map();
    for (const name of names) refusals.set(name, await views.refusal(member, name));
    return lookUpOf({ member, head, messages, refusals });
  });
}

/**
 * @param {object} [reader] the member it is read for, where one asks: its read is refused where its
 *   head lists the message and the views link no post to it (`messageAsSeenBy`)
 * @returns {Promise<ReturnType<typeof publishedMessage>>} the message `id` as the views show it, without its facts
 */
export async function readMessage(folder, id, reader) {
  return readViews(folder, (views) => (reader === undefined ? views.message(id, ['post']) : views.messageAsSeenBy(reader, id, ['post'])));
}

/**
 * @returns {Promise<typeof import('./views.mjs').NO_MARK>} the publication mark; no mark where there
 *   is none and no record, as on a board nothing was ever forwarded on
 * @throws {import('../refusal.mjs').BoardRefusal} `bad-record` where the mark is damaged, or is not
 *   there while the record is: the record's file holds nothing until a forwarder has written the mark,
 *   so the mark is lost, and the board is not read as an empty one. The record is looked at first, so
 *   a record made between the two looks is not taken for one whose mark is lost
 */
export async function readMark(folder) {
  const recordIsMade = await holdsBytes(folder.record);
  const text = await ownedText(folder.views.mark);
  if (text === undefined && recordIsMade) throw badView(`the publication mark ${folder.views.mark} is not there while the board's record is`);
  return parseMark(text);
}

/**
 * @returns {Promise<{ first: number, entries: object[] } | undefined>} the source's last page, as the
 *   publication appends to it; undefined for a source with none
 */
export async function readLastPage(folder, source) {
  const place = folder.views.source(source);
  const first = pagesFrom(await namesIn(place), Infinity).at(-1);
  if (first === undefined) return undefined;
  const text = await ownedText(path.join(place, String(first)));
  return { first, entries: text === undefined ? [] : parsePage(text).entries };
}

/** @returns {Promise<string[]>} the names the member's heads folder holds */
export async function headNames(folder, member) {
  return namesIn(folder.views.heads(member));
}

/** @returns {Promise<string[]>} the names the member's threads folder holds */
export async function threadEntryNames(folder, member) {
  return namesIn(folder.views.threads(member));
}

/**
 * The member's entry of each thread as of the mark. The forwarder removes an entry once a later one
 * counts at the mark it has moved to, so a thread this read finds only later entries of may have had
 * one removed under it, where the mark has moved since; where it has not, the thread is newer than the mark.
 */
async function threadEntriesAtMark(folder, member, mark, afterListing) {
  const names = await threadEntryNames(folder, member);
  await afterListing();
  if (hasEntryOnlyPast(names, mark.commit)) await startAgainWhereTheMarkMoved(folder, mark);
  return entriesAt(names, mark.commit);
}

/** What a member's entry of a thread holds, one removed since it was listed being read again through the newer mark. */
async function threadOfEntry(folder, member, name, mark) {
  const text = await viewText(path.join(folder.views.threads(member), name));
  if (text === undefined) {
    await startAgainWhereTheMarkMoved(folder, mark);
    throw badView(`${member}'s entry of a thread, ${name}, was removed while the mark stayed at ${mark.commit}, which the forwarder never does`);
  }
  const thread = asView(() => parseThread(text), "a member's entry of a thread holds that thread");
  if (thread === undefined) throw badView(`${member}'s entry of a thread, ${name}, holds none`);
  return thread;
}

/** @throws {ViewRemoved} where a publication has moved the mark on from `mark` */
async function startAgainWhereTheMarkMoved(folder, mark) {
  if ((await readMark(folder)).commit !== mark.commit) throw new ViewRemoved();
}

/**
 * The member's head as of the mark. The forwarder removes a member's heads older than its head at
 * the mark it has moved to, so a head this read needs can be gone, as the file it names or, where
 * only later heads are left, as no head at or before the mark. Either is a publication's removal only
 * where the mark has moved since: the head that replaced it is from a commit after this read's mark,
 * or this read would have chosen it.
 */
async function headAtMark(folder, member, mark, afterListing) {
  const names = await headNames(folder, member);
  await afterListing();
  const name = headAt(names, mark.commit);
  const text = name === undefined ? undefined : await viewText(path.join(folder.views.heads(member), name));
  if (text !== undefined) return parseHead(text);
  if (names.length > 0) await startAgainWhereTheMarkMoved(folder, mark);
  if (name !== undefined) throw badView(`${member}'s head of commit ${name} was removed while the mark stayed at ${mark.commit}, which the forwarder never does`);
  if (await receivedThrough(folder, member, mark)) throw badView(`${member} has no head at or before commit ${mark.commit}, while its pages hold a post to it from then`);
  return NO_HEAD;
}

/**
 * Whether the member's pages of the posts it received hold one the mark covers. The publication of
 * the commit that recorded a member's first post wrote its first head too, and a member's newest
 * head at the mark is never removed, so such a member with no head has lost it.
 */
async function receivedThrough(folder, member, mark) {
  const place = folder.views.source({ records: 'posts', of: 'recipient', member });
  const [first] = pagesFrom(await namesIn(place), 0);
  const text = first === undefined ? undefined : await ownedText(path.join(place, String(first)));
  return text !== undefined && parsePage(text).entries.some(({ commit }) => commit <= mark.commit);
}

async function refusalView(folder, member, name) {
  const text = await viewText(folder.views.refusal(member, name));
  return text === undefined ? undefined : parseRefusal(text);
}

/** The text of a view written once; undefined where there is none. */
async function viewText(file) {
  const read = await regularTextIfPresent(file);
  if (read?.notRegular) throw badView(`${file} is no regular file`);
  return read?.text;
}

/**
 * The records of `kinds` a message's links name, as `publishedMessage` takes them; where none are
 * given, every record of the message, its log read from its first fact up to the first number no
 * link has, since the forwarder numbers a log without a gap.
 */
async function messageFiles(folder, id, kinds) {
  const files = [];
  const added = async (kind) => {
    const target = await linkTarget(path.join(folder.views.links, linkName(id, kind)));
    if (target !== undefined) files.push(await fileLinked(folder, target, { id, kind }));
    return target !== undefined;
  };
  for (const kind of kinds ?? RECORD_KINDS) await added(kind);
  for (let number = 1; kinds === undefined && await added(String(number)); number += 1);
  return { post: files.find(({ kind }) => kind === 'post'), facts: files.filter(({ kind }) => kind !== 'post') };
}

/**
 * The record a link names, with whom its message is between. A link that cannot be read says neither,
 * and is as one from the board's start: the record it was of is held, and cannot be read.
 */
async function fileLinked(folder, target, { id, kind }) {
  let pointer;
  try {
    pointer = parsePointer(target);
  } catch (error) {
    if (!(error instanceof ViewNotRead)) throw error;
    return { kind, commit: 0, address: undefined, ...refusedAs(error) };
  }
  const { from, to, ...where } = pointer;
  return { kind, commit: where.commit, address: { from, to }, ...await recordAsHeld(folder, where, { id, kind }) };
}

/** What gives the record a link names and its place in the record, or throws why it cannot be read, so whoever reads it first judges whom it may be told to. */
async function recordAsHeld(folder, where, { id, kind }) {
  try {
    const { seq, record } = await recordAt(folder, where, { id, kind });
    return isStandIn(record) ? refusedAs(unreadableMessage(id)) : { record: () => record, place: () => seq };
  } catch (error) {
    return refusedAs(error);
  }
}

/** A record that cannot be read, by why. */
function refusedAs(error) {
  const refuse = () => { throw error; };
  return { record: refuse, place: refuse };
}

/** Reads each record of the source that `pointersAfter` finds. */
async function recordsAfter(folder, source, range) {
  const read = [];
  for (const { seq, id, kind, commit, at, length } of await pointersAfter(folder, source, range)) read.push({ seq, record: (await recordAt(folder, { commit, at, length }, { id, kind })).record });
  return read;
}

/** Reads the source's pages from the one that can hold a record after `after`, until `limit` pointers are found. */
async function pointersAfter(folder, source, { after, limit, mark }) {
  const place = folder.views.source(source);
  const entries = [];
  for (const first of pagesFrom(await namesIn(place), after)) {
    if (entries.length >= limit) break;
    const text = await ownedText(path.join(place, String(first)));
    if (text !== undefined) entries.push(...entriesAfter([parsePage(text)], { after, mark, limit: limit - entries.length }));
  }
  return entries;
}

/** @returns {Promise<string | undefined>} what the link says, nothing where what is there is no link, or undefined where there is none */
async function linkTarget(link) {
  try {
    return await readlink(link);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error?.code)) return undefined;
    if (error?.code === 'EINVAL') return '';
    throw error;
  }
}

/** The record the line `where` names holds, where it is the one `named` names (`recordInLine`), or its message's stand-in where the forwarder could not read it. */
async function recordAt(folder, where, named) {
  if (isHeldUnread(where)) return { record: standInNamed(named) };
  return recordInLine(await bytesAt(folder.views.commit(where.commit), where), named);
}

/** The record's token for `commit`, as the first line of the commit's file says it, every token being as long as `token`. */
async function tokenOfCommit(folder, { commit, token }) {
  const length = Buffer.byteLength(commitLine({ commit, token }));
  return tokenInLine(await bytesAt(folder.views.commit(commit), { commit, at: 0, length }));
}

/** The bytes of a commit file a pointer names, the file opened without waiting, as `regularTextIfPresent` opens one, and the pointer checked against it before it is read. */
async function bytesAt(file, { commit, at, length }) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if (error?.code === 'ENOENT') throw badView(`a link or page names commit ${commit}, whose file is not there`);
    throw error;
  }
  try {
    const status = await handle.stat();
    if (!status.isFile()) throw badView(`${file} is no regular file`);
    if (at + length > status.size) throw badView(`a link or page names bytes ${at} to ${at + length} of commit ${commit}, past the end of its file`);
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(length), 0, length, at);
    if (bytesRead !== length) throw badView(`a link or page names bytes ${at} to ${at + length} of commit ${commit}, past the end of its file`);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

/** The text of a page or the mark, refused where its place holds no whole version or cannot be read, as the views are the board's own (`readWholeOwnedRecord`). */
async function ownedText(place) {
  return (await readWholeOwnedRecord(place, { damaged: badView, unreadable: unreadableView })).text;
}

async function namesIn(folder) {
  try {
    return await readdir(folder);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error?.code)) return [];
    throw error;
  }
}
