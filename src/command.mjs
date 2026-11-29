import { argumentsFor } from './forms.mjs';
import { BoardRefusal } from './refusal.mjs';
import { SUBCOMMANDS } from './subcommands.mjs';

/** The exit status of each outcome of a `board` invocation. */
export const EXIT = Object.freeze({ success: 0, refusal: 1, badInvocation: 2 });

/**
 * @typedef {object} CommandIo what a subcommand may reach beyond its arguments
 * @property {() => Promise<{ port: object, forward?: Function }>} board the configured board
 * @property {() => Promise<object>} port the configured board's port
 * @property {() => Promise<string>} readStdin all of standard input
 * @property {(value: unknown) => void} emit prints one JSON value before the final one
 * @property {() => AbortSignal} [stopSignal] a signal that aborts when the process is asked to stop
 */

/**
 * Answers one invocation of the `board` command.
 *
 * @param {string[]} args the arguments after the command's name
 * @param {CommandIo} io
 * @returns {Promise<{ exitCode: number, value: unknown }>} the exit status and the one JSON value to
 *   print: the subcommand's answer, or `{ refused, why }` for a refusal (exit 1) or a bad
 *   invocation (exit 2); any other error is a refusal `board-failed` with the error's message
 */
export async function runCommand(args, io) {
  const [name, ...rest] = args;
  if (name === '--help') return { exitCode: EXIT.success, value: help() };
  if (name === undefined) return badInvocation('board needs a subcommand; see board --help');
  if (!Object.hasOwn(SUBCOMMANDS, name)) return badInvocation(`board has no subcommand ${JSON.stringify(name)}; see board --help`);
  try {
    const { form, run } = SUBCOMMANDS[name];
    return { exitCode: EXIT.success, value: await run(argumentsFor(form, rest), io) };
  } catch (error) {
    return refused(asRefusal(error), name);
  }
}

/** Keeps every outcome inside the contract: an error that is not a refusal is refused as `board-failed`. */
function asRefusal(error) {
  return error instanceof BoardRefusal ? error : new BoardRefusal('board-failed', error?.message ?? String(error));
}

function help() {
  const subcommands = Object.fromEntries(Object.entries(SUBCOMMANDS).map(([name, row]) => [name, { arguments: row.arguments, does: row.does }]));
  return { usage: 'board <subcommand> [arguments]', subcommands };
}

function refused({ code, message, details }, name) {
  if (code === 'bad-invocation') return badInvocation(`board ${name}: ${message}`);
  return { exitCode: EXIT.refusal, value: { refused: code, why: message, ...details } };
}

function badInvocation(why) {
  return { exitCode: EXIT.badInvocation, value: { refused: 'bad-invocation', why } };
}
