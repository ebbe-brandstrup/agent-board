import { BoardRefusal } from '../refusal.mjs';
import { ownFoldersOf, requireOwnFolders, writerInOwnFolders } from './board-folders.mjs';
import { commitOwnedRecord, readWholeOwnedRecord } from './owned-record.mjs';

/**
 * A kind of record a member keeps for itself on the local board, one for each member, in its state
 * folder as `owned-record.mjs` keeps a record: the record whole at each version, each commit made on the
 * version it was changed from. Of commits on one version exactly one lands, and a commit on a
 * version any later commit has passed over lands nothing. No reader or writer holds anything another
 * process waits on, so a member process stopped at any point of a read or a commit holds back none of
 * the member's others. The place keeps the latest version alone, so the record does not grow with the
 * commits made.
 *
 * A read and a commit take the member's own folders, as `ownFoldersOf` gives them; a change asks for
 * them itself. Each refuses `bad-record` for a record whose text the board did not write, and for a
 * place that holds no whole version where something other than a commit left it so.
 *
 * @template R
 * @param {{ place: 'wakes' | 'turn', what: string, empty: R, parse: (text: string) => R, serialise: (record: R) => string }} kind
 *   the place in the member's own folders, what a refusal calls the record, the record of a member that
 *   never wrote one, and its text
 */
export function ownRecords({ place, what, empty, parse, serialise }) {
  /**
   * @param {import('./board-folders.mjs').OwnFolders} own
   * @returns {Promise<{ record: R, version: number }>} the record, and its version, -1 where none was ever committed
   * @throws {TypeError} where `own` is not from `ownFoldersOf`
   */
  async function read(own) {
    const { text, version } = await readWholeOwnedRecord(requireOwnFolders(own)[place], { damaged: (why) => new BoardRefusal('bad-record', `the member's ${what} ${why}`) });
    return { record: text === undefined ? empty : parse(text), version };
  }

  /**
   * Commits `record` as the version after `version`.
   *
   * @param {import('./board-folders.mjs').OwnFolders} own
   * @param {number} version the version the record was changed from, as `read` read it; -1 for none
   * @param {R} record
   * @param {() => number} now milliseconds since the epoch, which stamps the commit's temporary files
   * @returns {Promise<boolean>} true once committed; false, writing nothing, where the record is no
   *   longer at `version`
   * @throws {TypeError} where `own` is not from `ownFoldersOf`
   * @throws {BoardRefusal} `bad-record` as `commitOwnedRecord` refuses a place it cannot land in
   */
  async function commit(own, version, record, now) {
    return commitOwnedRecord(writerInOwnFolders(own), own[place], version, serialise(record), now);
  }

  /**
   * Changes the member's record and commits it whole, reading it again and changing it again where
   * another of the member's processes committed first.
   *
   * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
   * @param {import('../member-id.mjs').MemberId} member
   * @param {(record: R) => R | undefined | Promise<R | undefined>} changeOf undefined refuses the
   *   change; the record it was given leaves it as it is, and nothing is written
   * @param {import('../timing.mjs').Timing} timing
   * @returns {Promise<R | undefined>} the record as changed; undefined where the change was refused
   */
  async function change(folder, member, changeOf, timing) {
    const own = await ownFoldersOf(folder, member);
    for (;;) {
      const { record, version } = await read(own);
      const changed = await changeOf(record);
      if (changed === undefined || changed === record) return changed;
      if (await commit(own, version, changed, timing.clock.now)) return changed;
    }
  }

  return Object.freeze({ read, commit, change });
}
