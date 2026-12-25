import { keptTurnStarts } from '../agy/turn-starts.mjs';
import { textKey } from '../turn-record.mjs';
import { agyTurns } from './agy.mjs';
import { claudePrompt, claudeTurns } from './claude.mjs';
import { codexTurns } from './codex.mjs';

/**
 * @typedef {object} TurnSource how one kind of record of a session's turns, which a harness's row names (`turns.kept`), is read
 * @property {() => { take: (entry: object) => void, turns: () => import('../turn-end.mjs').HarnessTurn[] }} reader makes a reader of its entries
 * @property {(event: object, io: { entriesOf: (file: string) => () => Promise<object[]>, agyIdle: (event: object) => () => Promise<object[]>, readFile: (file: string) => Promise<string> }) => () => Promise<object[]>} entries
 *   given an event, a function that gives the record's entries that are new at each call
 * @property {(event: object, turns: import('../turn-end.mjs').HarnessTurn[]) => string | undefined} turn the turn the event is of; undefined where the record does not hold it yet
 * @property {(event: object) => boolean} begins whether a prompt event begins a turn, rather than comes within one
 * @property {(event: object, turns: import('../turn-end.mjs').HarnessTurn[], record: import('../turn-record.mjs').TurnRecord) => string[]} prompts
 *   the texts the event shows the session was given that `record` holds no prompt of, each as the reader gives it
 */

const oneOf = (text) => (typeof text === 'string' ? [text] : []);

/** @type {Readonly<Record<string, Readonly<TurnSource>>>} */
export const TURN_SOURCES = Object.freeze({
  claude: Object.freeze({
    reader: claudeTurns,
    entries: (event, io) => io.entriesOf(event.transcript_path),
    turn: (event) => event.prompt_id,
    begins: () => true,
    prompts: (event) => oneOf(event.prompt).map(claudePrompt),
  }),
  codex: Object.freeze({
    reader: codexTurns,
    entries: (event, io) => io.entriesOf(event.transcript_path),
    turn: (event) => event.turn_id,
    begins: () => true,
    prompts: (event) => oneOf(event.prompt),
  }),
  agy: Object.freeze({
    reader: agyTurns,
    entries: agyEntries,
    turn: (_event, turns) => turns.at(-1)?.id,
    begins: ({ invocationNum }) => invocationNum === 0,
    prompts: (_event, turns, record) => notHeld(turns.at(-1), record),
  }),
  pi: Object.freeze({
    reader: wholeTurns,
    entries: (event) => once(event.turns),
    turn: (event) => event.turn,
    begins: ({ begins }) => begins === true,
    prompts: (event) => oneOf(event.prompt),
  }),
});

/**
 * agy's idleness is looked at before the transcript, so a turn that began between the two is not taken for ended.
 */
function agyEntries(event, io) {
  const [steps, idle] = [io.entriesOf(event.transcriptPath), io.agyIdle(event)];
  return async () => {
    const seen = await idle();
    return [...await steps(), { starts: await keptTurnStarts(event, io), conversation: event.conversationId }, ...seen];
  };
}

/** The typed prompts of a turn the record holds none of, each as often as it was typed. */
function notHeld(turn, record) {
  const held = record.prompts.filter((prompt) => prompt.turn === turn?.id).map(({ text }) => text);
  return (turn?.prompts ?? []).filter(({ typed }) => typed).map(({ text }) => text).filter((text) => {
    const at = held.indexOf(textKey(text));
    if (at !== -1) held.splice(at, 1);
    return at === -1;
  });
}

/** A reader of turns given whole, as a harness's own extension follows them. */
function wholeTurns() {
  const turns = [];
  return { take: (turn) => turns.push(turn), turns: () => [...turns] };
}

function once(entries = []) {
  let left = entries;
  return async () => {
    const now = left;
    left = [];
    return now;
  };
}
