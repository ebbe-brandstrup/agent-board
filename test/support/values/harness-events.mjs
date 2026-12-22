import { readFileSync } from 'node:fs';

const RECORDINGS = new URL('../../recordings/', import.meta.url);
const recordings = new Map();

/**
 * A recording of one event a harness sent the board's door, as `test/recordings/<harness>/<event>.json`
 * holds it: `{ recorded, event }`, where `recorded` names the harness's version and the probe or the
 * real-harness run it was taken from, and `event` is what the harness gave the door, whole.
 * A pi recording also holds `sessionId`, the session its extension's context named, since pi gives
 * its handlers the session apart from the event. Each file is read once per run.
 *
 * @param {string} harness a row's name, `claude`, `codex`, `agy` or `pi`
 * @param {string} name the event's name, as the harness gives it, such as `UserPromptSubmit`, or a
 *   name of its own for a second recording of one event, such as `SessionEnd-clear`
 * @returns {{ recorded: string, event: object, sessionId?: string }}
 * @throws {Error} where there is no recording of that event
 */
export function recordingOf(harness, name) {
  const key = `${harness}/${name}`;
  if (!recordings.has(key)) recordings.set(key, readRecording(key));
  return recordings.get(key);
}

/**
 * The event a harness gives one of the package's hook commands on standard input, as JSON text: its
 * recording (`recordingOf`), with `fields` set over it. `fields` carries a case's own values, such as
 * its session, its prompt or its transcript, each replacing the field of that name whole.
 *
 * pi's extension gives the receiver `session_start`'s reason as `--session-start`, and its
 * `message_start` event itself, as JSON on standard input, of which `piUserMessage` makes one for a
 * user message.
 *
 * @param {string} harness `claude`, `codex`, `agy` or `pi`
 * @param {string} name the event's name, such as `UserPromptSubmit`
 * @param {object} [fields]
 * @returns {string}
 */
export function harnessEvent(harness, name, fields = {}) {
  return JSON.stringify({ ...recordingOf(harness, name).event, ...fields });
}

/** pi's recorded `message_start`, as its extension gives `board-receive`, holding a user message whose one part is `text`. */
export function piUserMessage(text) {
  return harnessEvent('pi', 'message_start', { message: { ...recordingOf('pi', 'message_start').event.message, content: [{ type: 'text', text }] } });
}

/** The home folder a recording names in place of the one it was taken under, which is not the folder of the user it was taken as. */
export const RECORDED_HOME = '/home/someone';

/**
 * A recording's text with the home folder it was taken under written as `RECORDED_HOME`, wherever
 * it appears whole: in a path, a file URI, and the folder name Claude Code makes of a path, every
 * character but a letter or a digit a `-`. Every recording is written through it, so none names the
 * user it was taken as.
 *
 * @param {string} text a recording, as JSON text
 * @param {string} home the home folder it was taken under, an absolute path without a trailing slash
 * @returns {string} the text, which names the home folder in no form
 * @throws {Error} where `home` is not an absolute path without a trailing slash, or where the text
 *   still names the home folder once rewritten: its folders in order, in any letter case, with any
 *   characters but letters and digits, or `%`-escapes, between them, as an escaped or encoded path does
 */
export function homeRedacted(text, home) {
  if (!/^\/[^/]/.test(home) || home.endsWith('/')) throw new Error(`the home folder must be an absolute path without a trailing slash, not ${JSON.stringify(home)}`);
  const rewritten = text.replace(whole(home), RECORDED_HOME).replace(whole(folderNameOf(home)), folderNameOf(RECORDED_HOME));
  if (inAnyForm(home).test(rewritten)) throw new Error(`the recording still names the home folder ${home} in a form the rewrite does not take; write that form as ${RECORDED_HOME}`);
  return rewritten;
}

/** `literal` where no letter or digit follows it, so that a folder whose name only starts with its last folder's is not it. */
const whole = (literal) => new RegExp(`${escaped(literal)}(?![A-Za-z0-9])`, 'g');
/** `home`'s folders in order, whole, with any separators or `%`-escapes between them, in any letter case. */
const SEPARATOR = '(?:%[0-9A-Fa-f]{2}|[^A-Za-z0-9])';
const inAnyForm = (home) => new RegExp(`(?<=^|${SEPARATOR})${home.split('/').filter(Boolean).map(escaped).join(`${SEPARATOR}+`)}(?![A-Za-z0-9])`, 'i');
/** The folder name Claude Code gives a project at `path`. */
const folderNameOf = (path) => path.replace(/[^A-Za-z0-9]/g, '-');
const escaped = (literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readRecording(key) {
  try {
    return JSON.parse(readFileSync(new URL(`${key}.json`, RECORDINGS), 'utf8'));
  } catch (error) {
    throw new Error(`there is no recording ${key}.json under test/recordings: ${error.message}`);
  }
}
