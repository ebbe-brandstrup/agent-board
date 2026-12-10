import path from 'node:path';

/** The file of the plugin folder that is the receiver's one-file build. */
export const RECEIVER_FILE = 'board-receive.mjs';

/**
 * The one command line `Stop` asks the agent to run and `PreToolUse` lets run: the plugin's own
 * receiver, as the member, for the agy harness, in the conversation's session. Each part a shell
 * would split or expand is quoted.
 *
 * @param {{ pluginRoot: string, member: string, conversationId: string }} input `pluginRoot` is the
 *   plugin's folder, an absolute path
 * @returns {string}
 */
export function receiverCommand({ pluginRoot, member, conversationId }) {
  const parts = ['node', path.join(pluginRoot, RECEIVER_FILE), '--as', member, '--harness', 'agy', '--session', conversationId];
  return parts.map(shellWord).join(' ');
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

function shellWord(word) {
  return SAFE_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}
