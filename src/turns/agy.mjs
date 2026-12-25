import { turnLog } from './turn-log.mjs';

/** What a person typed, as agy keeps it: its text between two tags, what agy adds for its model after them. */
const TYPED = /^<USER_REQUEST>\n([\s\S]*)\n<\/USER_REQUEST>/;
/** How agy tells its model that a hook refused the end of its turn, which goes on. */
const REFUSED_END = 'Stop hook blocked termination:';
/** The source agy gives a step a hook added. */
const BY_A_HOOK = 'SYSTEM_SDK';
/** The commands agy keeps as typed prompts though its model is not asked about them. */
const AGY_COMMANDS = new Set(['/compact']);

/** What a step says of the turn it is in: a prompt its model was given, a reply it ended with, or, with neither, that the turn goes on. None where it says nothing. */
const MEANS = {
  USER_INPUT: ({ content }) => {
    const text = TYPED.exec(content)?.[1] ?? content;
    return AGY_COMMANDS.has(text.trim()) ? undefined : { prompt: { text, typed: true } };
  },
  SYSTEM_MESSAGE: ({ source, content }) => {
    if (content.includes(REFUSED_END)) return {};
    return source === BY_A_HOOK ? undefined : { prompt: { text: content, typed: false } };
  },
  PLANNER_RESPONSE: ({ content = '', tool_calls: calls = [] }) => (calls.length > 0 ? {} : { reply: content }),
};

/**
 * Reads an agy conversation's turns from its transcript, one step a line, where its turns begin and when agy was last idle.
 *
 * The transcript marks neither a turn's start nor its end. A turn begins at the first step from one of the starts
 * the board's hook kept (`{ starts, conversation }`, `agy/turn-starts.mjs`), and is named by its conversation and that start, as every
 * conversation numbers its own steps from the first; what came before the first is of
 * no turn. It has ended once the next begins, or agy says it is idle with every step of it
 * (`{ idleAt: <steps> }`, `agy/idle.mjs`): whole where its last step is an answer that calls no tool, and otherwise cut off, as
 * agy keeps no step for an answer that was aborted or failed. What a hook told the model is no prompt.
 *
 * Each entry of a kind but a step takes the place of the last of its kind, so they may be given in any order.
 *
 * @returns {{ take: (entry: object) => void, turns: () => import('../turn-end.mjs').HarnessTurn[] }}
 */
export function agyTurns() {
  const steps = [];
  let starts = [];
  let conversation;
  let idleAt = 0;
  return {
    take: (entry) => {
      if (entry.starts !== undefined) ({ starts, conversation } = entry);
      else if (entry.idleAt !== undefined) idleAt = entry.idleAt;
      else steps.push(entry);
    },
    turns: () => turnsOf({ steps, starts, conversation, idleAt }),
  };
}

function turnsOf({ steps, starts, conversation, idleAt }) {
  const log = turnLog();
  let answered = false;
  const end = () => log.end(answered ? 'whole' : 'cut');
  const begin = (start) => {
    end();
    log.begin(`${conversation}/${start}`);
    answered = false;
  };
  const left = [...starts];
  for (const step of steps) {
    while (left[0] <= step.step_index) begin(left.shift());
    const means = MEANS[step.type]?.(step);
    if (means === undefined) continue;
    answered = means.reply !== undefined;
    if (means.prompt !== undefined) log.given(means.prompt);
    if (answered) log.said(means.reply);
  }
  left.forEach(begin);
  if (idleAt > Math.max(steps.at(-1)?.step_index ?? -1, starts.at(-1) ?? -1)) end();
  return log.turns();
}
