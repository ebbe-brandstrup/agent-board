import { argumentsFor } from './forms.mjs';
import { BoardRefusal } from './refusal.mjs';
import { SUBCOMMANDS } from './subcommands.mjs';

/** The exit status of each outcome of a `board` invocation. */
export const EXIT = Object.freeze({ success: 0, refusal: 1, badInvocation: 2 });

/**
 * @typedef {object} CommandIo what a subcommand may reach beyond its arguments
 * @property {(limit?: { timeout?: number }) => Promise<{ port: object, forward?: Function, wakeInterval: number }>} board the
 *   configured board, opened at the first call; a command with a time limit gives it as `timeout`, in
 *   milliseconds, at that call, and the board ends every wait it makes for the command by then
 * @property {(limit?: { timeout?: number }) => Promise<object>} port the configured board's port, as `board` opens it
 * @property {() => Promise<string>} readStdin all of standard input
 * @property {(path: string) => Promise<string>} readFile the text of the file at `path`, as UTF-8
 * @property {(value: unknown) => void} emit prints one JSON value before the final one
 * @property {Record<string, string | undefined>} env the process's environment, as its harness gave it
 * @property {() => AbortSignal} [stopSignal] a signal that aborts when the process is asked to stop
 */

/**
 * @typedef {{ exitCode: number, value: unknown, stderr?: string, stdout?: string }} Outcome the exit status, the one
 *   JSON value to print, and any text for standard error or, in place of the value, for standard output alone
 */

/**
 * What a run answers when its outcome is more than a value to print with exit 0: the value, with
 * the exit status and the standard error or output a harness reads from the ended process.
 */
export class Answer {
  /**
   * @param {unknown} value the one JSON value to print
   * @param {{ exitCode?: number, stderr?: string, stdout?: string }} [how] `stdout` is text printed
   *   alone on standard output in place of the value, for a harness that takes the output whole
   */
  constructor(value, { exitCode = EXIT.success, stderr, stdout } = {}) {
    this.value = value;
    this.exitCode = exitCode;
    if (stderr !== undefined) this.stderr = stderr;
    if (stdout !== undefined) this.stdout = stdout;
    Object.freeze(this);
  }
}

/**
 * Answers one invocation of the `board` command.
 *
 * @param {string[]} args the arguments after the command's name
 * @param {CommandIo} io
 * @returns {Promise<Outcome>} the subcommand's answer, or `{ refused, why }` for a refusal (exit 1) or
 *   a bad invocation (exit 2); any other error is a refusal `board-failed` with the error's message
 */
export async function runCommand(args, io) {
  const [name, ...rest] = args;
  if (name === '--help') return { exitCode: EXIT.success, value: help() };
  if (name === undefined) return badInvocation('board needs a subcommand; see board --help');
  if (!Object.hasOwn(SUBCOMMANDS, name)) return badInvocation(`board has no subcommand ${JSON.stringify(name)}; see board --help`);
  const { reason, ...outcome } = await answer(`board ${name}`, SUBCOMMANDS[name], rest, io);
  return outcome;
}

/**
 * Answers one invocation of a command that has a single form, such as `board-receive`, with
 * `--help` printing its form and what it does.
 *
 * A command a harness runs as one of its hooks is `forHarness`: since a harness reads an exit 2 from
 * a hook as its own signal, such as Claude Code blocking the prompt, a refusal and a bad invocation
 * alike exit 1, and their reason goes on standard error too, where the harness shows it.
 *
 * @param {string} name the command's name
 * @param {{ arguments: string, does: string, form: object, run: Function }} command as `subcommand` makes it
 * @param {string[]} args the arguments after the command's name
 * @param {object} io what its run may reach
 * @param {{ forHarness?: boolean }} [how]
 * @returns {Promise<Outcome>} as `runCommand` answers, but for a harness's command as above
 */
export async function runSingleCommand(name, command, args, io, { forHarness = false } = {}) {
  if (args[0] === '--help') return { exitCode: EXIT.success, value: { usage: `${name} ${command.arguments}`, does: command.does } };
  const { reason, ...outcome } = await answer(name, command, args, io);
  if (!forHarness || reason === undefined) return outcome;
  return { exitCode: EXIT.refusal, value: outcome.value, stderr: `${reason}\n` };
}

/** @returns {Promise<Outcome & { reason?: string }>} with the refusal's reason, named by `label`, where it is one */
async function answer(label, { form, run }, args, io) {
  try {
    const result = await run(argumentsFor(form, args), io);
    if (!(result instanceof Answer)) return { exitCode: EXIT.success, value: result };
    return { exitCode: result.exitCode, value: result.value, ...(result.stderr === undefined ? {} : { stderr: result.stderr }), ...(result.stdout === undefined ? {} : { stdout: result.stdout }) };
  } catch (error) {
    return refused(asRefusal(error), label);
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

function refused({ code, message, details }, label) {
  const reason = `${label}: ${message}`;
  if (code === 'bad-invocation') return { ...badInvocation(reason), reason };
  return { exitCode: EXIT.refusal, value: { refused: code, why: message, ...details }, reason };
}

function badInvocation(why) {
  return { exitCode: EXIT.badInvocation, value: { refused: 'bad-invocation', why } };
}
