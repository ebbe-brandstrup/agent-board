import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { publish } from '../src/local/publication.mjs';
import { readViews } from '../src/local/view-reads.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import path from 'node:path';
import { criticsHead, FIRST, firstsPostLink, SECOND, boardWithOnePost, builder, critic, namesIn, publicationStamp, postOf } from './support/places/local/published-board.mjs';

/*
 * The local publication, against a real record and real folders: a member's heads: older ones removed under a
 * read, one removed or lost where the mark stays, and a head listing a message whose post is not linked.
 */

test("a member's heads older than its head at the mark are removed, and a read whose head was removed under it reads again through the newer mark", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await record.decide(() => postOf(SECOND, 'later'));
    let reads = 0;
    const unread = await readViews(folder, async (views) => {
      reads += 1;
      if (reads === 1) await publish(folder, record, { now: publicationStamp });
      return { mark: views.mark.commit, unread: (await views.head(critic)).unread };
    });
    assert.deepEqual([reads, unread], [2, { mark: 2, unread: [FIRST.toString(), SECOND.toString()] }]);
    assert.deepEqual(await namesIn(folder.views.heads(critic)), ['2']);
  } finally {
    record.close();
  }
});

test("a read that listed a member's head before the publication that removed it reads again through the newer mark", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await record.decide(() => postOf(SECOND, 'later'));
    let listings = 0;
    const publishedOnceListed = async () => {
      listings += 1;
      if (listings === 1) await publish(folder, record, { now: publicationStamp });
    };
    const unread = await readViews(folder, async (views) => ({ mark: views.mark.commit, unread: (await views.head(critic)).unread }), { afterListingTheHeads: publishedOnceListed });
    assert.deepEqual([listings, unread], [2, { mark: 2, unread: [FIRST.toString(), SECOND.toString()] }]);
  } finally {
    record.close();
  }
});

test("a member's head removed while the mark stays where it was is refused as a view the forwarder did not leave", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    const removedByAnother = () => rm(path.join(folder.views.heads(critic), '1'));
    const read = readViews(folder, async (views) => views.head(critic), { afterListingTheHeads: removedByAnother });
    await assert.rejects(read, (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /removed while the mark stayed at 1/.test(error.message));
  } finally {
    record.close();
  }
});

test("a member's read of its head is refused bad-record where its head is lost while its pages hold a post to it the mark covers, not read as no head", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await rm(criticsHead(folder));
    await assert.rejects(readViews(folder, (views) => views.head(critic)), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /has no head/.test(error.message));
  } finally {
    record.close();
  }
});

test("a member's read of a message its head lists whose post is not linked is refused bad-record, not read as a message the board does not hold", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await rm(firstsPostLink(folder));
    await assert.rejects(readViews(folder, (views) => views.messageAsSeenBy(critic, FIRST)), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /post is not linked/.test(error.message));
    assert.equal((await readViews(folder, (views) => views.messageAsSeenBy(builder, FIRST))).post(), undefined, "the sender's head does not list it");
  } finally {
    record.close();
  }
});
