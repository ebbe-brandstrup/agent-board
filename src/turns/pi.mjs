import { MAX_KEPT } from '../turn-record.mjs';
import { turnLog } from './turn-log.mjs';

/**
 * Follows a pi session's turns by the events pi gives its extension, since pi's record of its session does not say
 * who wrote a prompt. pi says so of each `input`, and a prompt is one once it enters the conversation, which
 * a prompt Escape puts back into the editor does not. A turn has ended with `agent_settled`, which comes
 * only once nothing goes on with it, and is named by the extension, as pi has no name for it. A prompt given to a pi without
 * a window, as print mode is, comes from no person, though pi names its source as one typed.
 *
 * @param {() => string} newId a name no turn had before
 * @returns {{ take: (name: string, event: object, pi: { hasUI: boolean }) => void, current: () => string | undefined, turns: () => import('../turn-end.mjs').HarnessTurn[] }}
 *   `take` an event, and whether pi has a window; `current` the turn that goes on, or the last one; `turns` the latest, no more than a turn record keeps the names of
 */
export function piTurns(newId) {
  const log = turnLog();
  /** What came in from no person and has not entered the conversation yet. */
  let notTyped = [];
  let failed = false;
  const latest = () => log.turns().slice(-MAX_KEPT);
  const kinds = {
    input: ({ text, source }, { hasUI }) => {
      if (source !== 'interactive' || !hasUI) notTyped.push(text);
    },
    before_agent_start: () => {
      failed = false;
      log.begin(newId());
    },
    message_start: ({ message }) => {
      if (message?.role !== 'user') return;
      const text = textOf(message.content);
      const at = notTyped.indexOf(text);
      if (at !== -1) notTyped = notTyped.toSpliced(at, 1);
      log.given({ text, typed: at === -1 });
    },
    message_end: ({ message }) => {
      if (message?.role !== 'assistant') return;
      failed = message.stopReason === 'error' || message.stopReason === 'aborted';
      log.said(textOf(message.content));
    },
    agent_settled: ({ aborted }) => log.end(aborted === true || failed ? 'cut' : 'whole'),
  };
  return {
    take: (name, event, pi) => {
      if (Object.hasOwn(kinds, name)) kinds[name](event, pi);
    },
    current: () => latest().at(-1)?.id,
    turns: latest,
  };
}

function textOf(content) {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  return content.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n');
}
