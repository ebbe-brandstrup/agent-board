import { claudePrompt, claudeTurns } from './claude.mjs';
import { codexTurns } from './codex.mjs';

/**
 * How each kind of transcript a harness's row names (`turns.kept`) is read: `turns` makes a reader of
 * its entries, and `prompt` gives a prompt event's text as that reader gives the same prompt, so the
 * two match.
 *
 * @type {Readonly<Record<string, Readonly<{ turns: () => { take: (entry: object) => void, turns: () => import('../turn-end.mjs').HarnessTurn[] }, prompt: (text: string) => string }>>>}
 */
export const TURN_READERS = Object.freeze({
  claude: Object.freeze({ turns: claudeTurns, prompt: claudePrompt }),
  codex: Object.freeze({ turns: codexTurns, prompt: (text) => text }),
});
