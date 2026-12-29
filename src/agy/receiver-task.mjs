import { RECEIVER_FILE } from './receiver-command.mjs';

/**
 * The receiver a conversation's agent started last, as the conversation's transcript tells it.
 *
 * agy answers a command it runs on in the background with a step that names the command's task and the command line, and
 * adds a step naming the task once the command has ended, only after it asked its hooks about the model call that shows
 * it. One whose agy process ended first gets no such step.
 *
 * @param {{ source?: string, content?: string }[]} steps the conversation's, as its transcript holds them
 * @returns {{ task: string, runs: boolean } | undefined} its task, and whether agy has yet to say that it ended, which is
 *   no word on whether it did; undefined where the agent never started one
 */
export function lastStarted(steps) {
  const startedAt = steps.findLastIndex(({ content = '' }) => startedTask(content) !== undefined);
  if (startedAt === -1) return undefined;
  const task = startedTask(steps[startedAt].content);
  const toldOfItsEnd = steps.slice(startedAt + 1).some(({ source, content = '' }) => source === 'SYSTEM' && content.includes(`Task id "${task}"`));
  return { task, runs: !toldOfItsEnd };
}

/** The task of a receiver that a step says runs in the background; undefined for any other step. */
function startedTask(content) {
  const [, task, description] = /^Tool is running as a background task with task id: (\S+)\r?\nTask Description: (.*)$/m.exec(content) ?? [];
  return description?.includes(RECEIVER_FILE) ? task : undefined;
}
