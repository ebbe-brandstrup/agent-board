/**
 * The one refusal every part of the board throws. `code` is the stable, machine-readable reason
 * (`bad-member`, `bad-config`, …) that the `board` command prints as `refused`; the message is the
 * human-readable `why`; `details` are further fields the command prints beside them, such as the
 * `id` of a post whose request may be on the board.
 */
export class BoardRefusal extends Error {
  /**
   * @param {string} code
   * @param {string} why
   * @param {Record<string, string>} [details]
   */
  constructor(code, why, details = {}) {
    super(why);
    this.name = 'BoardRefusal';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}
