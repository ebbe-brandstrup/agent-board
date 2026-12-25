/**
 * The environment a case runs a command with: `base`, with `more` set over it, and the `NODE_OPTIONS`
 * of both, `more`'s first, so a fixture a case loads into a board's commands runs before, and beside,
 * the one the board's own environment loads rather than in its place.
 *
 * @param {Record<string, string | undefined>} base
 * @param {Record<string, string | undefined>} more
 * @returns {Record<string, string | undefined>}
 */
export function envOver(base, more) {
  const options = [more.NODE_OPTIONS, base.NODE_OPTIONS].filter(Boolean).join(' ');
  return { ...base, ...more, ...(options === '' ? {} : { NODE_OPTIONS: options }) };
}
