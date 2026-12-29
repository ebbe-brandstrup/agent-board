import { shellWord } from '../command-line.mjs';
import { framedMessages } from '../../../../src/receiver/frame.mjs';

/**
 * What the scripted model answers a harness, decided from the turn the harness sends it: a case
 * decides when a turn runs, which tool it calls and when it ends by what it types, and a message the
 * board hands the session is answered as the board's rules tell a session to answer it.
 *
 * A turn is read from the conversation in the model interface the harness speaks (`anthropic.mjs`,
 * `openai-responses.mjs`, `gemini.mjs`): whether it carries the result of a tool call, whether that
 * call's command still runs, and its text, a tool's result's included, which every interface reads
 * alike, so a situation is answered one way whatever the harness.
 */

/**
 * What a case types to have the model hold its turn open, in a shell tool call, until the file
 * `file` exists. Refuses a path with white space in it, which the typed text cannot carry.
 */
export function holdUntil(file) {
  if (/\s/.test(file)) throw new Error(`a file to hold a turn until has no white space in its path: ${JSON.stringify(file)}`);
  return `HOLD-UNTIL ${file}`;
}

/**
 * The file the tool a held turn runs writes as it starts, `file` with `.running` added: once it exists, the tool runs,
 * so a harness that waits for its tool-start hooks before it runs the tool has run them.
 */
export function heldToolRuns(file) {
  return `${file}.running`;
}

/** What a case types to have the model refuse the turn's request, so the turn ends on a model error. */
export function failTurn() {
  return 'FAIL-TURN';
}

/** What a message's text carries to have the model that is shown it post no reply, so only its session can record it read. */
export function leftUnanswered() {
  return 'LEAVE-UNANSWERED';
}

/** What a case types to have the model say, with `board ask`, that the turn is for the ask `thread`, before it ends the turn. */
export function filedUnder(thread) {
  return `FILED-UNDER ${thread}`;
}

/**
 * What a case types to have the model run the exact shell command `command` (encoded as base64 so
 * quotes, shell metacharacters and newlines pass through the terminal intact).
 */
export function runCommand(command) {
  return `RUN-COMMAND ${Buffer.from(command, 'utf8').toString('base64')}`;
}

/** agy's request that the session start the board's receiver: the command line on a line of its own after a blank one. */
const RECEIVER_REQUEST = /Start the agent board's receiver now[\s\S]*?\n\n(?<command>node [^\n]+)\n/;

/**
 * The model's answer to one turn.
 *
 * - A turn that carries a tool's result with a frame of the board in its text, in the result or
 *   beside it, is replied to as below.
 * - A turn that carries the result of a command still running, which a harness's shell tool gives
 *   once it stops waiting, waits on it again, so a held turn stays held.
 * - A turn that carries any other tool's result starts the board's receiver where agy's request to is
 *   beside it, as below, and is otherwise ended, with the text `DONE`.
 * - A turn whose text ends asking for `failTurn()` is refused, as a model refuses an invalid request;
 *   where a harness joins the refused prompt to the next, the turn is answered as the rest asks.
 * - A turn whose text asks for `holdUntil(file)` calls the shell with a command that writes
 *   `heldToolRuns(file)` and then ends once `file` exists; where it asks more than once, as a turn's
 *   text after a compaction was seen holding an earlier ask, the last ask decides.
 * - A turn whose text ends asking for `filedUnder(thread)` runs `board ask` for that thread, where `reply` says as whom.
 * - A turn whose text carries a frame of the board's replies to the framed message with `board post`,
 *   as the board's rules tell a session to, where `reply` says how this session posts; it is answered
 *   with text where it does not, and where the text carries `leftUnanswered()`.
 * - A turn whose text is agy's request to start the board's receiver runs that command line in the
 *   background.
 * - Any other turn is answered with the text `OK`.
 *
 * What a turn was asked is read from its text alone, never from what a hook `added` beside it, which may
 * quote what was asked before; a frame and the receiver's request are read from both.
 *
 * @param {{ carriesToolResult: boolean, running?: number, text: string, added?: string }} turn `running` the id
 *   the harness gives a command still running, where the tool's result says it runs
 * @param {{ reply?: { board: string, as: string } }} [settings] `reply.board` the path of the `board`
 *   command a session runs with node, and `reply.as` the member the session is
 * @returns {{ text: string } | { shell: string, background?: true } | { wait: number } | { refuse: string }}
 */
export function answerTo({ carriesToolResult, running, text, added = '' }, { reply } = {}) {
  const shown = `${added}\n${text}`;
  const [frame] = framedMessages(shown).filter(({ from }) => from !== undefined);
  const replied = frame && reply && !text.includes(leftUnanswered()) ? { shell: replyCommand(reply, frame) } : undefined;
  const receiver = RECEIVER_REQUEST.exec(shown);
  const started = receiver ? { shell: receiver.groups.command, background: true } : undefined;
  if (carriesToolResult) return replied ?? (running === undefined ? started ?? { text: 'DONE' } : { wait: running });
  if (text.trimEnd().endsWith(failTurn())) return { refuse: 'the scripted model refuses this request' };
  const hold = [...text.matchAll(/HOLD-UNTIL (?<file>\S+)/g)].at(-1);
  if (hold) return { shell: `touch ${shellWord(heldToolRuns(hold.groups.file))} && until [ -e ${shellWord(hold.groups.file)} ]; do sleep 0.1; done` };
  const filed = /FILED-UNDER (?<thread>\S+)\s*$/.exec(text);
  if (filed && reply) return { shell: boardCommand(reply, ['ask', filed.groups.thread, '--as', reply.as]) };
  const run = [...text.matchAll(/RUN-COMMAND (?<encoded>[A-Za-z0-9+/=]+)/g)].at(-1);
  if (run) return { shell: Buffer.from(run.groups.encoded, 'base64').toString('utf8') };
  return replied ?? started ?? { text: 'OK' };
}

function replyCommand(reply, { id, from }) {
  return boardCommand(reply, ['post', '--from', reply.as, '--to', from.toString(), '--reply-to', id.toString(), 'seen']);
}

const boardCommand = ({ board }, args) => ['node', board, ...args].map(shellWord).join(' ');
