import path from 'node:path';

/** The file of the plugin folder that is the receiver's one-file build. */
export const RECEIVER_FILE = 'board-receive.mjs';

/**
 * The wait, in milliseconds, the agent is told to give the receiver's command before agy runs it on in the background:
 * the least agy's tool takes. agy shows its model what a command printed within that wait as the call's result, and all
 * the command printed once it ends, so one that prints within the wait and ends after it is shown twice. The agy row's
 * `earliestWake` keeps a wake past it.
 */
export const RECEIVER_WAIT_MS = 500;

/**
 * The one command line the hooks ask the agent to run: the plugin's own
 * receiver, as the member, for the agy harness. The receiver reads its conversation from
 * `ANTIGRAVITY_SOURCE_METADATA` in the command's environment, so the command line is identical
 * across conversations and an exact permission rule can name it before any conversation exists.
 * The receiver's path is always in single quotes, so the rule a user writes in agy's settings to
 * let it run, which agy matches against the command as written, takes one form for every plugin
 * folder; each other part a shell would split or expand is quoted.
 *
 * @param {{ pluginRoot: string, member: string }} input `pluginRoot` is the
 *   plugin's folder, an absolute path
 * @returns {string}
 */
export function receiverCommand({ pluginRoot, member }) {
  const parts = ['--as', member, '--harness', 'agy'];
  return ['node', singleQuoted(path.join(pluginRoot, RECEIVER_FILE)), ...parts.map(shellWord)].join(' ');
}

/**
 * What a session's start or a model call tells the agent, which agy gives it as a system message. The turn may hold work
 * of its own, which a request to end it would cut short.
 *
 * @param {string} command the receiver's command line
 * @returns {string}
 */
export function startInstruction(command) {
  return `${toStart(command)}\n\nThen go on with what you were doing.`;
}

/**
 * What a turn's end tells the agent it sends back, which agy gives it as a system message.
 *
 * @param {string} command the receiver's command line
 * @returns {string}
 */
export function stopInstruction(command) {
  return `${toStart(command)}\n\nThen end your turn.`;
}

function toStart(command) {
  return `Start the agent board's receiver now: use run_command to run exactly this command line, in the background, with WaitMsBeforeAsync ${RECEIVER_WAIT_MS}, and do not wait for it, so that a message posted to you wakes you. Run it nowhere else and change nothing in it:\n\n${command}`;
}

const SAFE_WORD = /^[\w@%+=:,./-]+$/;

export function shellWord(word) {
  return SAFE_WORD.test(word) ? word : singleQuoted(word);
}

export function singleQuoted(word) {
  return `'${word.replaceAll("'", "'\\''")}'`;
}
