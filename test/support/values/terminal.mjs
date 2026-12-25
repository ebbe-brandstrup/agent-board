/**
 * Whether a terminal of the test's own can be made here: by `tmux`, where it was found, or why a
 * case that runs a program in one is left out.
 *
 * @param {string | undefined} tmux where `tmux` was found, undefined where it was not
 * @returns {{ tmux: string } | { leftOut: string }}
 */
export function terminalOn(tmux) {
  return tmux === undefined ? { leftOut: "tmux, which makes a terminal of the test's own, is not on the search path" } : { tmux };
}
