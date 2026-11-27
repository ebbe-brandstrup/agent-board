/**
 * The one refusal every part of the board throws. `code` is the stable, machine-readable reason
 * (`bad-member`, `bad-config`, …) that the `board` command prints as `refused`; the message is the
 * human-readable `why`.
 */
export class BoardRefusal extends Error {
  /**
   * @param {string} code
   * @param {string} why
   */
  constructor(code, why) {
    super(why);
    this.name = 'BoardRefusal';
    this.code = code;
  }
}
