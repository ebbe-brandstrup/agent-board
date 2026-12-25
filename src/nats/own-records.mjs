import { listedEntryOf, writtenOnRevision } from './key-revisions.mjs';
import { isLive } from './stream-views.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * A record a member keeps for itself on the NATS board: its key in one bucket, written only with the
 * member's credential. A change is committed against the revision it was made from, which the bucket
 * refuses where another write came first, so of processes changing the record at once exactly one
 * commits on each revision and the other changes the record again. It is read through the bucket's
 * stream leader, so a read after a commit sees it.
 *
 * @template R
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member
 * @param {{ bucket: string, empty: R, parse: (text: string) => R, serialise: (record: R) => string }} kind
 *   the bucket, the record of a member that never wrote one, and its text
 */
export function ownRecordOf(client, member, { bucket, empty, parse, serialise }) {
  const key = SUBJECTS.memberKey(member);

  /** @returns {Promise<{ record: R, revision: number }>} the record, and the revision of the key's last entry, 0 where it has none */
  async function read() {
    const entry = await listedEntryOf(client, { bucket, key });
    if (entry === undefined) return { record: empty, revision: 0 };
    return { record: isLive(entry) ? parse(new TextDecoder().decode(entry.data)) : empty, revision: entry.seq };
  }

  /**
   * Changes the record and commits it whole, changing it again where another commit came first.
   *
   * @param {(record: R) => R | undefined | Promise<R | undefined>} changeOf undefined refuses the
   *   change; the record it was given leaves it as it is, and nothing is written
   * @returns {Promise<R | undefined>} the record as changed; undefined where the change was refused
   */
  async function change(changeOf) {
    for (;;) {
      const { record, revision } = await read();
      const changed = await changeOf(record);
      if (changed === undefined || changed === record) return changed;
      if (await committed(revision, serialise(changed))) return changed;
    }
  }

  /** Writes the record where the key's last entry is still `revision`, as `writtenOnRevision` says. */
  function committed(revision, text) {
    return writtenOnRevision(client, { bucket, key, revision, text }, async () => {
      const now = await read();
      return { text: serialise(now.record), revision: now.revision };
    });
  }

  return { read, change };
}
