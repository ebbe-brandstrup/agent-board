/**
 * The form of what a board stores, named by every board this build makes: a NATS board in the first
 * record of its stream (`nats/form.mjs`), a local board in its folder (`local/folder-form.mjs`). A
 * board that names any other form, or none, is refused rather than read, as the board has no upgrade
 * path.
 *
 * It is a number and a word for what the form brought, so two changes made apart, each raising the
 * number by one, do not give two forms one name.
 *
 * Any change to what a board stores changes this value: a new kind of record, a field, a table, a
 * file. That covers a change after which this build does not read what a board made before it
 * stored, or needs of a board what one made before it lacks, and also one an earlier build could not
 * read, so a board is never read by a build that does not know all it holds. Nothing else is needed
 * for such a board to be refused. Both boards name this one value, so it changes for both whenever either
 * board's stored form changes: a board of the other kind made before the change is refused too,
 * which costs nothing, as commands and forwarders of different builds do not share a board. The
 * tests that hold what each board stores, written by hand, fail naming this value when what is
 * stored changes.
 */
export const BOARD_FORM = '9-owner-reads';
