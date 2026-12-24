import { reasonOfRefusal } from '../../../src/command.mjs';

/**
 * The arguments that have a command print the contract a run of it is held to.
 *
 * @param {string} name the command
 * @param {string[]} args the arguments of the run
 * @returns {string[]} for `board`, those of the subcommand run
 */
export function helpArgsFor(name, [first]) {
  return name === 'board' && first !== undefined ? [first, '--help'] : ['--help'];
}

/**
 * Whether how a command's run ended is one its contract tells of. A run that neither succeeded nor
 * was ended by a signal is held to be a refusal its contract names unless it is seen to be one of
 * the two other ends a command has: its contract, printed for a run with no arguments, or a door's
 * answer that hands over with exit 2. Anything else, such as a crash or a form not recognised, is not.
 *
 * What the command names and which stream it speaks on are read from what its `--help` printed, so a
 * new command or door is held to its contract with nothing added here.
 *
 * @param {string} name the command
 * @param {{ status: number | null, stdout: string, stderr: string }} ended how the run ended, and what it printed
 * @param {{ stdout: string, stderr: string }} help what the command prints for `helpArgsFor` the run
 * @returns {boolean}
 */
export function isAccountedFor(name, ended, help) {
  if (ended.status === 0 || ended.status === null) return true;
  const isDoor = help.stdout === '';
  const contract = contractIn(isDoor ? help.stderr : help.stdout);
  if (contract === undefined) return false;
  if (isDoor && ended.status === 2) return ended.stderr !== '' && (ended.stdout === '' || typeof lastValue(ended.stdout)?.ended === 'string');
  const said = isDoor ? ended.stderr : ended.stdout;
  if (said === (isDoor ? help.stderr : help.stdout)) return true;
  const codes = Object.keys(contract.refuses);
  return isDoor ? codes.some((code) => said.split('\n').some((line) => line.startsWith(reasonOfRefusal(name, code, '')))) : codes.includes(lastValue(said)?.refused);
}

/** The contract `--help` printed; for a subcommand `board` does not have, the one its refusal carries. */
function contractIn(printed) {
  const value = lastValue(printed);
  const contract = value?.contract ?? value;
  return contract?.refuses === undefined ? undefined : contract;
}

/** The last JSON value printed, a line each; undefined where the last line is none. */
function lastValue(printed) {
  try {
    return JSON.parse(printed.trimEnd().split('\n').at(-1));
  } catch {
    return undefined;
  }
}
