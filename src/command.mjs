import { versioned } from './answer-version.mjs';
import { argumentsFor, asksForHelp } from './forms.mjs';
import { BoardRefusal } from './refusal.mjs';
import { BOARD, SUBCOMMANDS } from './subcommands.mjs';

/** The exit status of each outcome of a `board` invocation. */
export const EXIT = Object.freeze({ success: 0, refusal: 1, badInvocation: 2 });

/**
 * @typedef {object} CommandIo what a subcommand may reach beyond its arguments
 * @property {(limit?: { timeout?: number, signal?: AbortSignal, finishingStop?: AbortSignal }) => Promise<{ port: object, forward?: Function, wakeInterval: number }>} board the
 *   configured board, opened at the first call; a command with a time limit gives it as `timeout`, in
 *   milliseconds, at that call, and the board ends every wait it makes for the command by then; one that asks the
 *   board through its port until it is stopped gives its `signal`, which ends a wait on a NATS server, and one that records its end there
 *   once it is stopped gives it as `finishingStop`, past which, or past its time limit, it waits there until the server has been silent for one request wait (`Timing`)
 * @property {(limit?: { timeout?: number }) => Promise<object>} port the configured board's port, as `board` opens it
 * @property {() => Promise<string>} readStdin all of standard input
 * @property {(path: string) => Promise<string>} readFile the text of the file at `path`, as UTF-8
 * @property {(file: string) => string} absolutePath a file's path from the root, a relative one taken from the folder the command runs in
 * @property {(folder: string, copies: { from: string, to: string }[]) => Promise<void>} copyFiles copies files into a member's folder, as `copyAttachments` does
 * @property {import('./system-clock.mjs').Clock} clock
 * @property {(value: unknown) => void} emit prints one JSON value before the final one
 * @property {Record<string, string | undefined>} env the process's environment, as its harness gave it
 * @property {() => AbortSignal} [stopSignal] a signal that aborts when the process is asked to stop
 */

/**
 * @typedef {{ exitCode: number, value: unknown, stderr?: string, stdout?: string, gaveUp?: true }} Outcome the exit status, the one
 *   JSON value to print, and any text for standard error or, in place of the value, for standard output alone; and
 *   whether the run gave up on the board while it had not answered, so its process ends without waiting for it (`ended`)
 */

/**
 * What a run answers when its outcome is more than a value to print with exit 0: the value, with
 * the exit status and the standard error or output a harness reads from the ended process; or a
 * refusal it came to only once its work was done, said as a thrown one is; and whether it gave up on
 * work still waiting.
 */
export class Answer {
  /**
   * @param {unknown} value the one JSON value to print
   * @param {{ exitCode?: number, stderr?: string, stdout?: string, refusal?: unknown, gaveUp?: boolean, told?: string, context?: { event: string, text: string } }} [how] `stdout` is text printed
   *   alone on standard output in place of the value, for a harness that takes the output whole; `refusal` is said in
   *   place of the value, as a thrown error is: a `BoardRefusal` as it is, anything else as `board-failed`; `told` is
   *   one sentence the user of the harness that runs the command must be told, which a harness's door puts in its
   *   harness's shape, as it does `context`, what the session's agent is told beside the prompt of `event`
   */
  constructor(value, { exitCode = EXIT.success, stderr, stdout, refusal, gaveUp = false, told, context } = {}) {
    this.value = value;
    this.exitCode = exitCode;
    if (stderr !== undefined) this.stderr = stderr;
    if (stdout !== undefined) this.stdout = stdout;
    if (refusal !== undefined) this.refusal = refusal;
    if (gaveUp) this.gaveUp = true;
    if (told !== undefined) this.told = told;
    if (context !== undefined) this.context = Object.freeze({ ...context });
    Object.freeze(this);
  }
}

/**
 * Answers one invocation of the `board` command, whose own contract also names its subcommands. Every value it
 * prints carries the version of `board`'s answers, whatever the subcommand gave (`versioned`).
 *
 * @param {string[]} args the arguments after the command's name
 * @param {CommandIo} io
 * @returns {Promise<Outcome>} as `runSingleCommand` answers for the subcommand; for `board` itself,
 *   its contract on `--help` (exit 0) and with no arguments (exit 2), and a bad invocation for a
 *   subcommand it does not have
 */
export async function runCommand(args, io) {
  const outcome = await outcomeOf(args, emittingVersioned(io));
  return { ...outcome, value: versioned(outcome.value) };
}

/** `io` as a subcommand is given it: nothing is read from it here, and each value it is given to print goes out versioned. */
function emittingVersioned(io) {
  return Object.create(io, { emit: { value: (value) => io.emit(versioned(value)) } });
}

/** @returns {Promise<Outcome>} what `runCommand` answers, its value without the version */
async function outcomeOf(args, io) {
  const [name, ...rest] = args;
  if (name === undefined) return { exitCode: EXIT.badInvocation, value: boardContract() };
  if (name === '--help') return { exitCode: EXIT.success, value: boardContract() };
  if (Object.hasOwn(SUBCOMMANDS, name)) return runSingleCommand(`board ${name}`, SUBCOMMANDS[name], rest, io);
  return { exitCode: EXIT.badInvocation, value: badInvocation(`board has no subcommand ${JSON.stringify(name)}`, boardContract()) };
}

/**
 * Answers one invocation of a command that has a single form, such as `board-receive` or one of
 * `board`'s subcommands.
 *
 * What the command says of itself, its contract or a refusal, is one JSON value on standard output.
 * A command a harness runs (`forHarness`) says it on standard error instead, since standard output is
 * the harness's to read, and as the harness's user is shown it: a refusal is its reason, naming the
 * command and the code, and only `--help`, a bare run and a bad invocation print the contract, as one
 * line of JSON, after the reason where there is one. Such a command never exits 2 for it: a harness
 * reads that from a hook as its own signal, as Claude Code blocks the prompt.
 *
 * @param {string} name the command as its caller writes it
 * @param {import('./contract.mjs').Command} command
 * @param {string[]} args the arguments after the command's name
 * @param {object} io what its run may reach
 * @returns {Promise<Outcome>} the command's answer; its contract for `--help` (exit 0) and, where its
 *   form requires something, for no arguments (exit 2); `{ refused, why }` for a refusal (exit 1), and
 *   `{ refused: 'bad-invocation', why, contract }` for a bad invocation (exit 2). Any error that is
 *   not a refusal is a refusal `board-failed` with the error's message
 */
export async function runSingleCommand(name, command, args, io) {
  const said = command.forHarness ? saidBesideItsHarness : saidToItsCaller;
  const contract = command.contract(name);
  if (asksForHelp(args)) return said({ exitCode: EXIT.success, value: contract, contract });
  if (args.length === 0 && command.needsArguments) return said({ exitCode: EXIT.badInvocation, value: contract, contract });
  try {
    const result = await command.run(argumentsFor(command.form, args), io);
    if (!(result instanceof Answer)) return { exitCode: EXIT.success, value: result };
    const { refusal, gaveUp, ...outcome } = result;
    const answer = refusal === undefined ? outcome : said(refused(asRefusal(refusal), name, contract));
    return gaveUp ? { ...answer, gaveUp } : answer;
  } catch (error) {
    return said(refused(asRefusal(error), name, contract));
  }
}

/**
 * @typedef {{ exitCode: number, value: object, reason?: string, contract?: import('./contract.mjs').Contract }} Said what a
 *   command says of itself: the value that says all of it, and its parts, a refusal's reason, naming
 *   the command and the code, and the contract where it is told
 */

/** @param {Said} said @returns {Outcome} */
function saidToItsCaller({ exitCode, value }) {
  return { exitCode, value };
}

/** @param {Said} said @returns {Outcome} */
function saidBesideItsHarness({ exitCode, value, reason, contract }) {
  const lines = [reason, contract && JSON.stringify(contract)].filter((line) => line !== undefined);
  return { exitCode: exitCode === EXIT.success ? EXIT.success : EXIT.refusal, value, stdout: '', stderr: `${lines.join('\n')}\n` };
}

/** Keeps every outcome inside the contract: an error that is not a refusal is refused as `board-failed`. */
export function asRefusal(error) {
  return error instanceof BoardRefusal ? error : new BoardRefusal('board-failed', error?.message ?? String(error));
}

/**
 * A refusal as a command a harness runs says it on standard error, on a line of its own.
 *
 * @param {string} name the command
 * @param {string} code the refusal's code
 * @param {string} why
 * @returns {string}
 */
export function reasonOfRefusal(name, code, why) {
  return `${name}: ${code}: ${why}`;
}

/** @returns {Said} */
function refused({ code, message, details }, name, contract) {
  const reason = reasonOfRefusal(name, code, message);
  if (code === 'bad-invocation') return { exitCode: EXIT.badInvocation, value: badInvocation(`${name}: ${message}`, contract), reason, contract };
  return { exitCode: EXIT.refusal, value: { refused: code, why: message, ...details }, reason };
}

function badInvocation(why, contract) {
  return { refused: 'bad-invocation', why, contract };
}

/** @returns {import('./contract.mjs').Contract & { subcommands: Record<string, { arguments: string, does: string }> }} */
function boardContract() {
  const subcommands = Object.fromEntries(Object.entries(SUBCOMMANDS).map(([name, row]) => [name, { arguments: row.arguments, does: row.does }]));
  return { usage: 'board <subcommand> [arguments]', ...BOARD, subcommands };
}
