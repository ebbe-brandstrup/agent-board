import path from 'node:path';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { receiverCommand, shellWord, singleQuoted } from './receiver-command.mjs';

const BOARD_FILE = 'board.mjs';
const UNSAFE_RULE_CHARS = /[()'\n\r\0]/;
const UNSAFE_PROMPT_CHARS = /[\n\r\0]/;
const DEFAULT_PROMPT = 'Ready on the agent board.';

/**
 * The canonical example input used by `README.md` and `check:docs` so documentation and verification
 * share one source of truth.
 */
export const EXAMPLE_RECIPE_INPUT = Object.freeze({
  pluginRoot: '/path/to/agent-board/dist/agy-plugin',
  member: 'run/critic',
});

/**
 * Closed list of commands an agy member's permission rules allow without approval prompts:
 * - `receiver`: exact receiver command matching `receiverCommand({ pluginRoot, member })` verbatim.
 * - `post`: prefix naming command path, verb, and `--from <member>`.
 * - `show` and `ask`: prefix naming command path, verb, and `--as <member>`.
 */
export const ALLOWED_COMMANDS = Object.freeze([
  Object.freeze({
    name: 'receiver',
    command: ({ pluginRoot, member }) => receiverCommand({ pluginRoot, member }),
  }),
  Object.freeze({
    name: 'post',
    command: ({ pluginRoot, member }) => `node ${singleQuoted(path.join(pluginRoot, BOARD_FILE))} post --from ${shellWord(member)}`,
  }),
  Object.freeze({
    name: 'show',
    command: ({ pluginRoot, member }) => `node ${singleQuoted(path.join(pluginRoot, BOARD_FILE))} show --as ${shellWord(member)}`,
  }),
  Object.freeze({
    name: 'ask',
    command: ({ pluginRoot, member }) => `node ${singleQuoted(path.join(pluginRoot, BOARD_FILE))} ask --as ${shellWord(member)}`,
  }),
]);

/**
 * Emits one agy `command(...)` permission rule per entry in `ALLOWED_COMMANDS` for `pluginRoot`
 * and `member`. Refuses inputs containing characters that `command(...)` cannot carry safely
 * without widening.
 *
 * @param {{ pluginRoot: string, member: string | MemberId }} input
 * @returns {string[]}
 * @throws {BoardRefusal} `bad-member` for a malformed member id, `bad-invocation` for an empty,
 *   relative, or unsafe `pluginRoot`
 */
export function agyPermissionRules({ pluginRoot, member }) {
  const id = validatedMember(member);
  validatedPluginRoot(pluginRoot);
  return ALLOWED_COMMANDS.map(({ command }) => `command(${command({ pluginRoot, member: id })})`);
}

/**
 * The agy `--settings` JSON object allowing only the member's board commands.
 *
 * @param {{ pluginRoot: string, member: string | MemberId }} input
 * @returns {{ permissions: { allow: string[] } }}
 */
export function agySettings({ pluginRoot, member }) {
  return { permissions: { allow: agyPermissionRules({ pluginRoot, member }) } };
}

/**
 * One-line shell launch command carrying `BOARD_MEMBER`, `--settings` for the session only, and
 * `-i` so the session is reachable from launch without approval prompts for board commands.
 *
 * @param {{ pluginRoot: string, member: string | MemberId, prompt?: string }} input
 * @returns {string}
 * @throws {BoardRefusal} `bad-member` or `bad-invocation`
 */
export function agyLaunchRecipe({ pluginRoot, member, prompt = DEFAULT_PROMPT }) {
  const id = validatedMember(member);
  const settings = agySettings({ pluginRoot, member: id });
  if (typeof prompt !== 'string' || prompt.trim() === '' || UNSAFE_PROMPT_CHARS.test(prompt)) {
    throw new BoardRefusal('bad-invocation', 'prompt must be a non-empty single-line string without control characters');
  }
  return `BOARD_MEMBER=${shellWord(id)} agy --settings ${singleQuoted(JSON.stringify(settings))} -i ${singleQuoted(prompt)}`;
}

function validatedMember(member) {
  return (MemberId.isMemberId(member) ? member : MemberId.parse(member)).toString();
}

function validatedPluginRoot(pluginRoot) {
  if (typeof pluginRoot !== 'string' || pluginRoot.trim() === '') {
    throw new BoardRefusal('bad-invocation', 'pluginRoot must be a non-empty string');
  }
  if (!path.isAbsolute(pluginRoot)) {
    throw new BoardRefusal('bad-invocation', `pluginRoot ${JSON.stringify(pluginRoot)} must be an absolute path`);
  }
  if (UNSAFE_RULE_CHARS.test(pluginRoot)) {
    throw new BoardRefusal('bad-invocation', `pluginRoot ${JSON.stringify(pluginRoot)} contains characters that cannot be carried safely in agy command(...) rules`);
  }
}
