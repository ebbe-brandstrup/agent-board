import { BoardRefusal } from '../refusal.mjs';
import { isLive as leaseIsLive, leaseUntil } from '../lease.mjs';
import { shaped } from '../shape.mjs';
import { timeText } from '../time-forms.mjs';
import { harnessLivesGiven } from '../harness-process.mjs';
import { isSameHost } from '../host-identity.mjs';

/** How many times a kept record is renewed within the length it stays live. */
export const RENEWALS_PER_LEASE = 4;

/**
 * @param {number} length milliseconds a forwarder's record stays live
 * @returns {number} the slice of it that paces looking at the record, the renewals' and a waiting
 *   post's alike: at least 1 ms
 */
export function leaseSlice(length) {
  return Math.max(1, Math.floor(length / RENEWALS_PER_LEASE));
}

/**
 * Whether a wait that needs a forwarder asks for one now: at once, then once each `every`, a slice
 * of the forwarder lease (`leaseSlice`), so a wait notices a forwarder gone, or has one started where
 * the board allows it, at most that much later.
 *
 * @param {{ askedAt: number | undefined, now: number, every: number }} input when the wait last
 *   asked, undefined where it has not; the time; and how often it asks
 * @returns {boolean}
 */
export function forwarderAskDue({ askedAt, now, every }) {
  return askedAt === undefined || now - askedAt >= every;
}
const RECORD = { holder: 'text', until: 'time', pid: 'text?', host: 'text?', startedAt: 'text?', released: 'time?', failed: 'text?', predecessors: 'list?', checked: 'positive-integer?' };
const REFUSAL = { code: 'bad-record', what: "a forwarder's record" };

/**
 * @typedef {Readonly<{ host: string, pid: number, startedAt: string }>} ForwarderProcess a forwarder's
 *   process by its host, id and the start time its host reports for it, so a process given the id
 *   since is told apart
 * @typedef {Readonly<{ holder: string, until: string, pid?: string, host?: string, startedAt?: string, released?: string, failed?: string,
 *   predecessors?: ForwarderProcess[], checked?: number }>} ForwarderRecord
 *   a running forwarder, by a token of its own, and the time its record lapses unless a later pass
 *   renews it, and the id of its process, as text, where its board's store says it, with the host it
 *   runs on and the start time that host reports for it, where the store names the process that far;
 *   `released` is when its holder let it go, after which it is never live, and `failed` why, where a
 *   failure ended its run. A local board's lease also
 *   carries, from holder to holder, the earlier holders that may still hold the record
 *   (`predecessors`, `inheritedFrom`) and the commit whose views its holder checked last (`checked`).
 */

/**
 * One rule says whether a board has a forwarder: a forwarder's record is live while its expiry is in
 * the future, and the board has a forwarder while any record it keeps is live. The local board keeps
 * one, the board's forwarder lease, and a NATS board one per forwarder. A running forwarder renews
 * its record as its work progresses (`runForwarding`), so a record is live while its forwarder
 * decides requests and lapses where it stops doing so; a forwarder starts only while no other's is
 * live, and one that stops cleanly lets its own go.
 *
 * @param {string} holder the forwarder's token
 * @param {number} now milliseconds since the epoch
 * @param {number} length milliseconds the record stays live, the board's forwarder lease
 * @param {string} [pid] the id of the forwarder's process, which whoever started it may use to find it
 * @param {{ identity?: { host: string, startedAt: string }, predecessors?: ForwarderProcess[], checked?: number }} [carried]
 *   the host the process runs on and the start time that host reports for it, so a successor can tell
 *   the process from another given its id since; the earlier holders it carries; the commit it checked
 *   last
 * @returns {ForwarderRecord}
 */
export function forwarderRecord(holder, now, length, pid, { identity, predecessors = [], checked } = {}) {
  return Object.freeze({
    holder,
    until: leaseUntil(now, length),
    ...(pid === undefined ? {} : { pid }),
    ...(identity === undefined ? {} : { host: identity.host, startedAt: identity.startedAt }),
    ...(predecessors.length === 0 ? {} : { predecessors }),
    ...(checked === undefined ? {} : { checked }),
  });
}

/**
 * What a forwarder claiming the lease takes over from the lease it read: the earlier holders that
 * may still hold the record, and the commit whose views were checked last. The earlier holders are
 * those the read lease carried, which its holder had not seen gone, and its holder too, where it
 * lapsed rather than let go and names its process by host, id and start time. A forwarder that
 * released its lease holds nothing, and one that names less cannot be told from a process given
 * its id since. So every forwarder that may still hold the record is carried from holder to holder,
 * however many hold the lease in between, until one sees it gone.
 *
 * @param {ForwarderRecord | undefined} read the lease the claim read, lapsed or released; undefined for none
 * @returns {{ predecessors: ForwarderProcess[], checked: number | undefined }}
 */
export function inheritedFrom(read) {
  const itself = read === undefined || read.released !== undefined ? undefined : recordedProcessOf(read);
  return { predecessors: [...(read?.predecessors ?? []), ...(itself === undefined ? [] : [itself])], checked: read?.checked };
}

/**
 * What a forwarder does about an earlier holder it carries, when it finds the record held, from what
 * this host says of the holder's process id: `end` it where it still runs on this host as the
 * process recorded, the same id with the same start time; carry it no further where it is `gone`,
 * the id running nothing or another program; `look-again` later where this host cannot read the
 * id's start time; and leave it, carried, to a forwarder on its own host where it ran `elsewhere`,
 * as no process here can end it. A holder with no host, or a looking forwarder that cannot name its
 * own, is `elsewhere` too (`isSameHost`): it is carried until its lease lapses, never ended or passed
 * over, so no forwarder takes over one that may be living. A holder that is the looking forwarder's own process, as where
 * forwarders run one after another in one process, is `self`: never ended, and carried no further.
 *
 * @param {ForwarderProcess} recorded
 * @param {{ host: string | undefined, pid: number, observed: import('../harness-process.mjs').Observation }} reading
 *   this host's name, the looking forwarder's process id, and what this host says of the recorded
 *   process id; not read where the holder ran elsewhere or is the looking process
 * @returns {'end' | 'gone' | 'look-again' | 'elsewhere' | 'self'}
 */
export function holderDecision(recorded, { host, pid, observed }) {
  if (!isSameHost(recorded.host, host)) return 'elsewhere';
  if (recorded.pid === pid) return 'self';
  if ('unreadable' in observed) return 'look-again';
  return harnessLivesGiven(recorded, { host, observed }) === 'alive' ? 'end' : 'gone';
}

/**
 * The earlier holders a lease carries on after a look at each (`holderDecision`): every one but those
 * seen gone and the looking forwarder's own process. So the list holds only forwarders that may still
 * hold the record, bounded by those still running or that no process here can look at.
 *
 * @param {ForwarderProcess[]} predecessors
 * @param {ReturnType<typeof holderDecision>[]} decisions one for each, in order
 * @returns {ForwarderProcess[]}
 */
export function stillCarried(predecessors, decisions) {
  return predecessors.filter((_, index) => !['gone', 'self'].includes(decisions[index]));
}

/** The process a lease names by host, id and start time; undefined where it names less. */
function recordedProcessOf(record) {
  if (record.pid === undefined || record.host === undefined || record.startedAt === undefined) return undefined;
  return Object.freeze({ host: record.host, pid: Number(record.pid), startedAt: record.startedAt });
}

/** @param {ForwarderRecord} record @returns {string} the text of the forwarder's record file */
export function serialiseForwarderRecord(record) {
  return JSON.stringify(record);
}

/**
 * @param {string} text
 * @returns {ForwarderRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not a record `serialiseForwarderRecord` writes
 */
export function parseForwarderRecord(text) {
  let plain;
  try {
    plain = JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a forwarder's record is JSON: ${error.message}`);
  }
  const record = shaped(plain, RECORD, REFUSAL);
  if (record.predecessors !== undefined) record.predecessors = record.predecessors.map((each) => Object.freeze(shaped(each, PROCESS, REFUSAL)));
  return Object.freeze(record);
}

const PROCESS = { host: 'text', pid: 'positive-integer', startedAt: 'text' };

/**
 * @param {ForwarderRecord | undefined} record
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the record is not released and its expiry is still to come. A release is
 *   a fact of the record rather than an expiry at the moment of release, so a released record is not
 *   live whatever the clock says, as after the clock steps back
 */
export function isLive(record, now) {
  return record !== undefined && record.released === undefined && leaseIsLive(record.until, now);
}

/**
 * @param {ForwarderRecord[]} records
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the board has a forwarder: any record is live
 */
export function hasLiveForwarder(records, now) {
  return records.some((record) => isLive(record, now));
}

/**
 * @param {ForwarderRecord} record the lease its holder lets go
 * @param {number} now milliseconds since the epoch
 * @param {string} [failed] why its run ended, where a failure ended it
 * @returns {ForwarderRecord} the same holder's record, released at `now` and lapsed from it, so the next
 *   claim may be made at once, saying why where a failure ended it
 */
export function releasedRecord(record, now, failed) {
  return Object.freeze({ ...record, until: leaseUntil(now, 0), released: timeText(now), ...(failed === undefined ? {} : { failed }) });
}
