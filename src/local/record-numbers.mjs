/**
 * The numbers a row of the local board's record holds, judged: which of them a board can have written,
 * and what any other is taken for. Every statement that reads a row by its numbers, or gives them,
 * says so through these, as SQL, so a number a hand or a failing disk left is taken one way wherever
 * it is met, whatever it is: a number out of range, a fraction, text or bytes.
 *
 * - A row's commit is a whole number from 1 to the board's last. Any other is taken for the first
 *   commit (`commitIn`), and a fraction between two commits for the lower, so every row is of a
 *   commit the board has.
 * - A row's `seq`, its place in the one order posts and facts are recorded in, is a whole number from 1 that a
 *   JavaScript number holds.
 * - A record's ordinal in a history is a whole number from 0, and lower than its `seq`, since a history
 *   holds some of its table's rows in their order.
 */

/** The number of the board's last commit, which `lastCommitOf` judges. */
const LAST_COMMIT = '(SELECT number FROM commits WHERE only = 1)';

/** The first `seq` too large for a board to reach, well within what a number holds exactly. */
const PAST_ANY_SEQ = 2 ** 52;

const isSeq = `(seq BETWEEN 1 AND ${PAST_ANY_SEQ - 1})`;

/** @returns {string} whether `column` holds a commit of the board's */
export const isCommit = (column) => `(typeof(${column}) = 'integer' AND ${column} BETWEEN 1 AND ${LAST_COMMIT})`;

/** @returns {string} the commit what `column` stamps is of; null where it stamps nothing */
export const commitIn = (column) => `(CASE WHEN ${column} >= 1 AND ${column} < ${LAST_COMMIT} + 1 THEN CAST(${column} AS INTEGER) WHEN ${column} IS NOT NULL THEN 1 END)`;

/** @returns {string} whether the row's numbers are ones a record of the board's is kept under */
export const isNumbered = `(${isSeq} AND ${isCommit('recorded_in')})`;

/** @returns {string} whether `column` holds an ordinal the row can have */
export const isOrdinal = (column) => `(${isSeq} AND typeof(${column}) = 'integer' AND ${column} >= 0 AND ${column} < seq)`;

/** @returns {string} the row's ordinal in `column`, null where it is none it can have */
export const ordinalIn = (column) => `(CASE WHEN ${isOrdinal(column)} THEN ${column} END)`;

/** The tables whose rows share one order: a thread is read from its posts and facts together, in the order they were recorded. */
const PLACED_TABLES = ['posts', 'facts'];

const lastSeqIn = (table) => `SELECT COALESCE(MAX(seq), 0) AS last FROM ${table} WHERE ${isSeq}`;

/** The `seq` the next post or fact is recorded with: the place after the last a board reads that a row of either holds. */
export const NEXT_SEQ = `(SELECT MAX(last) + 1 FROM (${PLACED_TABLES.map(lastSeqIn).join(' UNION ALL ')}))`;

/** @returns {boolean} whether `seq`, a row's place as SQLite gives it, is one a board reads its rows at */
export const isPlaceRead = (seq) => Number(seq) >= 1 && Number(seq) < PAST_ANY_SEQ;

/** @returns {string} the ordinal in `column` of the next row of `table` whose `key` is `value`, one past the last such a row can have */
export const nextOrdinal = (table, column, key, value) => `COALESCE((SELECT ${column} + 1 FROM ${table} WHERE ${key} = ${value} AND ${isOrdinal(column)} ORDER BY ${column} DESC LIMIT 1), 0)`;

const unionOf = (select, wheres) => wheres.map(select).join(' UNION ALL ');
const placedIn = (column) => `${column} >= ?1 AND ${column} < ?1 + 1`;
const unplacedIn = (column) => [`${column} < 1`, `${column} >= ${LAST_COMMIT} + 1`];

/**
 * The rows whose `column` is taken for the commit `?1` (`commitIn`), each once, by the index on it.
 *
 * @param {(where: string) => string} select the statement reading the rows a condition takes
 * @returns {string} one statement, which an `ORDER BY` may follow
 */
export const ofCommit = (column, select) => unionOf(select, [placedIn(column), ...unplacedIn(column).map((unplaced) => `?1 = 1 AND ${unplaced}`)]);

/**
 * As `ofCommit`, with the rows whose `column` is out of the board's range whatever commit is asked for.
 * Which commit published such a row is not known, so every publication and every check of one gives
 * it, and it is told as soon as it is damaged.
 */
export const ofCommitOrNone = (column, select) => unionOf(select, [placedIn(column), ...unplacedIn(column)]);

/** @returns {string} the last commit, through `?2`, `column` is taken for in a row `where` takes; null for none */
export const lastCommitIn = (column, where) => `SELECT CAST(MAX(${column}) AS INTEGER) AS touched FROM posts WHERE ${where} AND ${column} >= 1 AND ${column} < ?2 + 1
  UNION ALL SELECT 1 WHERE EXISTS (SELECT 1 FROM posts WHERE ${where} AND ${column} < 1) OR EXISTS (SELECT 1 FROM posts WHERE ${where} AND ${column} >= ${LAST_COMMIT} + 1)`;
