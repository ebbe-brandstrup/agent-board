import EVENTS from './harness-events.json' with { type: 'json' };

/**
 * The event a harness gives one of the package's hook commands on standard input, as JSON text:
 * the event `harness-events.json` holds for that harness and event name, with `fields` set over it.
 * The file holds one event object per harness and event, keyed by the harness's row name and then by
 * the event's name as the harness gives it; `fields` carries a case's own values, such as its
 * session, its prompt or its transcript, each replacing the field of that name whole.
 *
 * pi's events reach the receiver through its extension rather than as JSON: `session_start`'s
 * reason as `--session-start`, and the `input` event's text itself on standard input, so the file
 * holds none for pi.
 *
 * @param {string} harness `claude`, `codex` or `agy`
 * @param {string} name the event's name, such as `UserPromptSubmit`
 * @param {object} [fields]
 * @returns {string}
 */
export function harnessEvent(harness, name, fields = {}) {
  const event = EVENTS[harness]?.[name];
  if (event === undefined) throw new Error(`harness-events.json holds no ${name} event of ${harness}`);
  return JSON.stringify({ ...event, ...fields });
}
