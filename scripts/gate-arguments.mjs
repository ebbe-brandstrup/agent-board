/**
 * The gate `scripts/timed.mjs` is asked to run, from its arguments: a name, `--` and one shell command.
 *
 * @param {string[]} args
 * @returns {{ name: string, command: string } | undefined} the gate and its command, where the arguments are exactly those
 */
export function gateFrom(args) {
  const [name, separator, command, ...rest] = args;
  const given = name !== undefined && separator === '--' && command !== undefined && command !== '' && rest.length === 0;
  return given ? { name, command } : undefined;
}
