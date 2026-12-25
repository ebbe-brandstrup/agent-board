import path from 'node:path';

/** The file of the plugin folder that is the receiver's one-file build. */
export const RECEIVER_FILE = 'board-receive.mjs';

/**
 * The one command line `Stop` asks the agent to run: the plugin's own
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
 * What `Stop` tells the agent, which agy gives it as a system message.
 *
 * @param {string} command the receiver's command line
 * @returns {string}
 */
export function stopInstruction(command) {
  return `Start the agent board's receiver now: use run_command to run exactly this command line, in the background, and do not wait for it, so that a message posted to you wakes you. Run it nowhere else and change nothing in it:\n\n${command}\n\nThen end your turn.`;
}

const SAFE_WORD = /^[\w@%+=:,./-]+$/;

export function shellWord(word) {
  return SAFE_WORD.test(word) ? word : singleQuoted(word);
}

export function singleQuoted(word) {
  return `'${word.replaceAll("'", "'\\''")}'`;
}
