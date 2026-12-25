import { turnLog } from './turn-log.mjs';

/**
 * Reads a Codex thread's turns from its transcript, one JSON object a line.
 *
 * A turn begins with `task_started`, is named as its hooks name it (`turn_id`), and has ended with
 * `task_complete`, which Codex writes only once no hook refused the end; one with an `error`, and
 * `turn_aborted`, cut it off. What started the turn, its `turn_trigger`, is said of the turn and not of each prompt:
 * a turn `queue` started has the queued message first, and every prompt that joins a turn was typed.
 *
 * @returns {{ take: (entry: object) => void, turns: () => import('../turn-end.mjs').HarnessTurn[] }}
 */
export function codexTurns() {
  const log = turnLog();
  let nextIsTyped = false;
  const items = {
    UserMessage: ({ content }) => {
      log.given({ text: textOf(content), typed: nextIsTyped });
      nextIsTyped = true;
    },
    AgentMessage: ({ content }) => log.said(textOf(content)),
  };
  const kinds = {
    task_started: ({ turn_id: turn, turn_attribution: started }) => {
      log.begin(turn);
      nextIsTyped = started?.turn_trigger === 'user';
    },
    item_completed: ({ item }) => {
      if (Object.hasOwn(items, item?.type)) items[item.type](item);
    },
    task_complete: ({ error }) => log.end(error === undefined || error === null ? 'whole' : 'cut'),
    turn_aborted: () => log.end('cut'),
  };
  return {
    take: ({ type, payload }) => {
      if (type === 'event_msg' && Object.hasOwn(kinds, payload?.type)) kinds[payload.type](payload);
    },
    turns: log.turns,
  };
}

function textOf(content = []) {
  return content.filter(({ text }) => typeof text === 'string').map(({ text }) => text).join('\n');
}
