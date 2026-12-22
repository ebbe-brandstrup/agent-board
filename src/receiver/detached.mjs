import { Answer, EXIT } from '../command.mjs';
import { BoardRefusal } from '../refusal.mjs';

/**
 * Whether a receiver is started apart from the hook that runs it: where its harness waits on that
 * hook before the session goes on (`hook.waits`), as Codex does, and it was not itself given the
 * harness process to watch, which is how a receiver started apart is run.
 *
 * @param {object} harness the harness's row
 * @param {object | undefined} watching the harness process the receiver was given to watch
 * @returns {boolean}
 */
export function detaches(harness, watching) {
  return harness.hook.waits && watching === undefined;
}

/**
 * The harness process a hook gives the receiver it starts apart from itself, since that receiver no
 * longer has the harness among its ancestors.
 *
 * @param {object | undefined} harnessProcess the harness process the hook runs under, as it read it
 * @returns {object} the same
 * @throws {BoardRefusal} `no-harness-process` where the hook could not read it, as a receiver
 *   started apart could then never tell that its session ended
 */
export function harnessToWatch(harnessProcess) {
  if (harnessProcess !== undefined) return harnessProcess;
  throw new BoardRefusal('no-harness-process', 'cannot read the harness process this hook runs under, so a receiver started apart from the hook could never tell that its session ended; no receiver was started');
}

/**
 * What a hook answers once the receiver it started apart from itself has served or ended: once it
 * serves, exit 0 and nothing printed, the hook's work being done; where it ended first, what that
 * receiver answered, its exit status and both its outputs, so its harness shows a refusal where it
 * shows the hook's; where it was ended by a signal first, a failure saying so.
 *
 * @param {{ serving: true } | { status: number | null, signal: string | null, stdout: string, stderr: string }} end
 * @returns {Answer}
 */
export function hookAnswer(end) {
  if (end.serving) return new Answer(SERVING, { stdout: '' });
  if (end.status !== null) return new Answer({ serving: false, status: end.status }, { exitCode: end.status, stdout: end.stdout, stderr: end.stderr });
  const why = `the receiver was ended by ${end.signal} before it was armed`;
  return new Answer({ refused: 'board-failed', why }, { exitCode: EXIT.refusal, stdout: '', stderr: `board-receive: ${why}\n` });
}

const SERVING = Object.freeze({ serving: true });

/** The variable through which a hook names to the receiver it starts apart the descriptor it reads it on. */
export const STARTER_ENV = 'BOARD_RECEIVER_STARTER_FD';

/** The descriptor a hook gives the receiver it starts apart, on which the receiver speaks to it. */
export const STARTER_FD = 3;

/**
 * The descriptor on which a receiver speaks to the hook that started it apart from itself, as its
 * environment names it.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {number | undefined} `STARTER_FD` where `env` names it as a starter gives it; undefined
 *   otherwise, as for a receiver run by hand, which then writes no descriptor it was not given
 */
export function starterDescriptor(env) {
  return env[STARTER_ENV] === String(STARTER_FD) ? STARTER_FD : undefined;
}
