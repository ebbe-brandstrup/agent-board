import { RECEIVER_FILE } from './receiver-command.mjs';

/**
 * Whether the receiver a conversation's agent started last still runs, as the conversation's transcript tells it.
 *
 * agy answers a command it runs on in the background with a step that names the command's task and the command line, and
 * adds a step naming the task once the command has ended, only after it asked its hooks about the turn that end begins.
 * One whose agy process ended first gets no such step, so the answer is of use only for a conversation whose agent this
 * process told to start its receiver.
 *
 * @param {{ source?: string, content?: string }[]} steps the conversation's, as its transcript holds them
 * @returns {boolean}
 */
export function receiverRuns(steps) {
  const startedAt = steps.findLastIndex(({ content = '' }) => startedTask(content) !== undefined);
  if (startedAt === -1) return false;
  const task = startedTask(steps[startedAt].content);
  return !steps.slice(startedAt + 1).some(({ source, content = '' }) => source === 'SYSTEM' && content.includes(`Task id "${task}"`));
}

/** The task of a receiver that a step says runs in the background; undefined for any other step. */
function startedTask(content) {
  const [, task, description] = /^Tool is running as a background task with task id: (\S+)\r?\nTask Description: (.*)$/m.exec(content) ?? [];
  return description?.includes(RECEIVER_FILE) ? task : undefined;
}
