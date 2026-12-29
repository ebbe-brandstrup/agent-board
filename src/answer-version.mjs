/**
 * The version of `board`'s answers: one whole number for the form of all that `board` prints, each answer, refusal,
 * contract and line of a command that prints several. It is not the package's version.
 *
 * It rises when a reader written for the number before could be wrong:
 *
 * - a field is taken away, renamed, left out at times where it was always given, or changes type or meaning;
 * - a field with a closed set of values gets a new one: a thread's `kind`, a member's `state`, `queued`, `verifiedBy`, `filedBy`;
 * - a subcommand, an option or a refusal's code is renamed or taken away.
 *
 * It stays when something is only added: a field, a subcommand, an option, a refusal's code. So a reader compares it for
 * equality, ignores a field it does not know, and takes a refusal's code it does not know as a refusal.
 *
 * `test/answer-version.test.mjs` holds the closed sets, a refusal, and the forms of what the board's pure functions give the answers
 * of `threads`, `thread`, `show`, `members`, `post`, `read`, `finish`, `reopen` and `heartbeat`. It runs none of these subcommands:
 * `test/board-command.test.mjs` does, over a port written by hand, so a form their `run` changes fails there, in a case that does
 * not name the version. Neither sees what a board's own port changes. Whoever changes a `run` or a port, another subcommand's
 * answer, or the name of a subcommand, an option or a refusal's code asks by this rule whether the version rises.
 */
export const ANSWER_VERSION = 1;

/** What `board --help` says of the version. */
export const VERSION_SAID = 'Each value carries "version", a whole number that says which form board\'s answers have. It rises when a field is taken away, renamed, left out at times where it was always given, or changes type or meaning; a field with a closed set of values (a thread\'s `kind`, a member\'s `state`, `queued`, `verifiedBy`, `filedBy`) gets a new one; or a subcommand, an option or a refusal\'s code is renamed or taken away. It stays when something is only added. A program compares it for equality with the number it was written for, ignores a field it does not know, and takes a refusal\'s code it does not know as a refusal.';

/** What each subcommand's contract says of the version. */
export const VERSION_NOTED = 'Each value carries `version`, which `board --help` explains.';

/**
 * @template T
 * @param {T} value one value `board` prints
 * @returns {{ version: number } & T} the value with the version first, in the place of any `version` of its own
 */
export function versioned(value) {
  return Object.assign({ version: ANSWER_VERSION }, value, { version: ANSWER_VERSION });
}

/**
 * @param {unknown} answer a value read from what `board` printed
 * @returns {boolean} whether it is an answer in the form this build reads: a JSON object whose version is this one
 */
export function isUnderstood(answer) {
  return answer?.version === ANSWER_VERSION;
}

/**
 * @template {{ prints: string }} T
 * @param {Record<string, T>} rows each subcommand's declaration, by its name
 * @returns {Record<string, T>} the same, each saying in what it prints that every value carries the version
 */
export function notingTheVersion(rows) {
  return Object.fromEntries(Object.entries(rows).map(([name, row]) => [name, { ...row, prints: `${row.prints} ${VERSION_NOTED}` }]));
}
