import { turnLog } from './turn-log.mjs';

/** A paste as Claude Code gives it to its hooks and keeps it: its text between two tags, blank lines around them. */
const PASTE = /\n*<pasted_content id="([^"]*)">\n([\s\S]*?)\n<\/pasted_content id="\1">\n*/g;
/** A command the user typed that Claude Code gives the model a prompt for, as its transcript keeps it. */
const COMMAND = /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>(\/[^<]*)<\/command-name>/;
const COMMAND_ARGUMENTS = /<command-args>([\s\S]*?)<\/command-args>/;

/**
 * Reads a Claude Code session's turns from its transcript, one JSON object a line.
 *
 * A turn begins with the entry that has a `turnOrigin`, which every prompt that starts one has, and
 * no command run in Claude Code alone, and is named by that entry's `promptId`, as its hooks name it (`prompt_id`). A prompt that joins a
 * turn is a `queued_command`. A turn has ended with its `turn_duration`, which Claude Code writes only
 * once no hook refused the end, whatever its `showTurnDuration` says; a request a person interrupted
 * and an error of the model's cut it off. A prompt a person aborts before any answer goes back into the editor, and the
 * next one then follows the same entry as it did (`parentUuid`), so what is sent again is one turn, not two. Print mode writes no end, and says no person typed its prompt.
 *
 * @returns {{ take: (entry: object) => void, turns: () => import('../turn-end.mjs').HarnessTurn[] }}
 */
export function claudeTurns() {
  const log = turnLog();
  const reply = replyOfMessages();
  /** The entry the last turn's prompt followed. */
  let followed;
  const kinds = {
    user: (entry) => {
      if (entry.interruptedMessageId !== undefined) log.end('cut');
      if (entry.turnOrigin === undefined) return;
      if (entry.parentUuid !== undefined && entry.parentUuid === followed) log.takenBack();
      followed = entry.parentUuid;
      log.begin(entry.promptId);
      log.given({ text: claudePrompt(textOf(entry.message?.content)), typed: isAPersons(entry.origin) });
    },
    attachment: ({ attachment }) => {
      if (attachment?.type === 'queued_command') log.given({ text: claudePrompt(textOf(attachment.prompt)), typed: isAPersons(attachment.origin) });
    },
    assistant: ({ message, isApiErrorMessage }) => {
      if (isApiErrorMessage === true) log.end('cut');
      else log.said(reply(message));
    },
    system: ({ subtype }) => {
      if (subtype === 'turn_duration') log.end('whole');
    },
  };
  return {
    take: (entry) => {
      if (entry.isSidechain !== true && Object.hasOwn(kinds, entry.type)) kinds[entry.type](entry);
    },
    turns: log.turns,
  };
}

/**
 * @param {string} text a prompt as Claude Code gives it to its hooks, or keeps it in its transcript
 * @returns {string} the prompt as it was typed or pasted: a paste without its tags, and a command by its name and arguments
 */
export function claudePrompt(text) {
  const command = COMMAND.exec(text)?.[1];
  if (command !== undefined) return [command, COMMAND_ARGUMENTS.exec(text)?.[1] ?? ''].join(' ').trim();
  return text.replace(PASTE, (paste, id, pasted, at) => `${at === 0 ? '' : '\n'}${pasted}${at + paste.length === text.length ? '' : '\n'}`);
}

/** The text of the latest message, whose blocks the transcript keeps as entries of their own. */
function replyOfMessages() {
  let latest;
  return ({ id, content }) => {
    const text = textOf(content);
    latest = latest?.id === id ? { id, text: [latest.text, text].filter((part) => part !== '').join('\n') } : { id, text };
    return latest.text;
  };
}

function isAPersons(origin) {
  return origin?.kind === 'human';
}

function textOf(content) {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  return content.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n');
}
