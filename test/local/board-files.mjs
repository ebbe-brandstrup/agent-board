import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../../src/local/board-folder.mjs';
import { ownFoldersOf, writeInOwnFolder } from '../../src/local/board-folders.mjs';
import { openRecordForWriting, RecordUnavailable } from '../../src/local/record-store.mjs';
import { HELD_CODES, loadSqlite } from '../../src/local/sqlite.mjs';
import { parseRecord } from '../../src/records.mjs';
import { BoardRefusal } from '../../src/refusal.mjs';
import { requestFileName } from '../../src/forwarder/requests.mjs';
import { readMark } from '../../src/local/view-reads.mjs';
import { eventually } from '../watchdog.mjs';
import { systemTiming } from '../clock.mjs';

/**
 * What a local integration case reads and writes in a board's folder directly, beside the `board`
 * command: what a member's outbox holds, and what the board's record holds, read with a read-only
 * connection of the case's own (`observedRecord`), as no process of the board's reads the record
 * but its forwarder. Each read or write of the record waits while another connection holds it,
 * without a limit of its own, until the test's signal aborts. A request is named by what it asks for, `{ message, fact?, attempt? }`, as
 * `requestFileName` takes it, and written as a member's command writes one, atomically.
 *
 * @param {string} root the board folder
 * @param {AbortSignal} signal the test's signal, which ends every wait
 */
export function boardFiles(root, signal) {
  if (!(signal instanceof AbortSignal)) throw new TypeError("boardFiles takes the test's signal, so the test's end stops its waits");
  const folder = boardFolder(root);
  const jsonIn = async (where) => (await readdir(where).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
  const fromRecord = (query, absent) => onceAvailable(signal, () => queryOnce(query, absent));
  const queryOnce = (query, absent) => {
    const record = observedRecord(folder.record);
    if (record === undefined) return absent;
    try {
      return query(record);
    } finally {
      record.close();
    }
  };
  const refusalNow = (owner, asked) => fromRecord((record) => {
    const row = record.get('SELECT code, why FROM refusals WHERE owner = ? AND request = ?', owner.toString(), requestFileName(asked));
    return row === undefined ? undefined : new BoardRefusal(row.code, row.why);
  }, undefined);
  return {
    folder,
    writeToOutbox: async (owner, asked, text) => {
      const own = await ownFoldersOf(folder, owner);
      await writeInOwnFolder(own, path.join(own.outbox, requestFileName(asked)), text, systemTiming.clock.now);
    },
    /** Puts a request in the owner's outbox as a file this user makes, which the board's own writes refuse where the owner's grants name another user. */
    placeInOutbox: async (owner, asked, text) => {
      await mkdir(folder.outbox(owner), { recursive: true });
      await writeFile(path.join(folder.outbox(owner), requestFileName(asked)), text);
    },
    outboxFiles: (owner) => jsonIn(folder.outbox(owner)),
    unacknowledgedTo: async (member) => fromRecord((record) => record.all('SELECT id FROM posts WHERE recipient = ? AND acknowledged_in IS NULL ORDER BY seq', member.toString()).map(({ id }) => id), []),
    recordedPosts: () => fromRecord((record) => record.all('SELECT record FROM posts ORDER BY seq').map(({ record: text }) => parseRecord(text)), []),
    refusalOf: (owner, asked) => eventually(signal, () => refusalNow(owner, asked), (refusal) => refusal !== undefined),
    refusalNow,
    /**
     * Waits until the views members read show everything the record holds: the publication mark
     * covers the record's last commit. A case that saw something in the record waits for this before
     * a member's command is to see it too.
     */
    published: () => eventually(signal, async () => (await fromRecord((record) => record.get('SELECT number FROM commits WHERE only = 1').number, 0)) <= (await readMark(folder)).commit, Boolean, "the views show the record's last commit"),
    recordRefusal: (owner, asked, refusal) => onceAvailable(signal, async () => {
      const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
      try {
        await record.decide(() => ({ outcome: 'refused', owner, name: requestFileName(asked), refusal }));
      } finally {
        record.close();
      }
    }),
  };
}

/** What `work` gives once another connection no longer holds the record, as `eventually` waits for it. */
async function onceAvailable(signal, work) {
  const { value } = await eventually(signal, () => attempted(work), ({ available }) => available, 'the record is available, with no other connection holding it');
  return value;
}

/** @returns {Promise<{ available: true, value: unknown } | { available: false }>} what `work` gave, or that another connection held the record */
async function attempted(work) {
  try {
    return { available: true, value: await work() };
  } catch (error) {
    if (!(error instanceof RecordUnavailable)) throw error;
    return { available: false };
  }
}

const { DatabaseSync } = await loadSqlite();

/**
 * The record opened read-only, answering SQL, or undefined where the forwarder has not made it yet.
 * A read that finds another connection holding the record throws `RecordUnavailable`.
 *
 * @returns {{ get: Function, all: Function, close: () => void } | undefined}
 */
function observedRecord(file) {
  if (!existsSync(file)) return undefined;
  const database = held(() => new DatabaseSync(file, { readOnly: true, timeout: 0 }));
  let made;
  try {
    made = held(() => database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'commits'").get());
  } catch (error) {
    database.close();
    throw error;
  }
  if (made === undefined) {
    database.close();
    return undefined;
  }
  return {
    get: (sql, ...values) => held(() => database.prepare(sql).get(...values)),
    all: (sql, ...values) => held(() => database.prepare(sql).all(...values)),
    close: () => database.close(),
  };
}

function held(work) {
  try {
    return work();
  } catch (error) {
    if (HELD_CODES.includes(error?.errcode) || error?.errcode === 776) throw new RecordUnavailable(error);
    throw error;
  }
}
