/**
 * A stand-in for pi as an extension meets it, run in a process of its own, as pi runs its
 * extensions: `hostPi(factory, session)` calls the extension's factory with an API that refuses
 * what pi 1.10.0's `ExtensionAPI` refuses, then replays each event it is given on standard input, one
 * JSON object a line, to the extension's handlers for the event's `type` in the order they were
 * added, awaiting each, as pi does. Each handler is given a context naming `session` as its session.
 * After a `session_shutdown` for a session command, any reason but `quit`, it drops the extension's
 * handlers and calls its factory again, as pi 1.10.0 runs a new instance of each extension on
 * `/reload`, `/new`, `/resume` and `/fork`.
 *
 * It writes one JSON object a line on standard output: `{ replayed }` once an event's handlers have
 * resolved, `{ sent, options }` for each `sendUserMessage`, and `{ notified, type }` for each
 * `ctx.ui.notify`. A handler that throws, or an API call pi would refuse, ends it with exit 1 and the
 * reason on standard error.
 */
import { createInterface } from 'node:readline';

/** Every event pi 1.10.0's `ExtensionAPI.on` takes, from its `types.d.ts`. */
const PI_EVENTS = new Set(['after_provider_response', 'agent_before_settle', 'agent_end', 'agent_settled', 'agent_start', 'before_agent_start', 'before_provider_headers', 'before_provider_request', 'cache_warming_decision', 'context', 'context_with_system', 'input', 'mcp_servers_change', 'message_end', 'message_start', 'message_update', 'model_select', 'project_trust', 'provider_stream_event', 'resources_discover', 'session_before_compact', 'session_before_fork', 'session_before_switch', 'session_before_tree', 'session_compact', 'session_compact_failed', 'session_info_changed', 'session_shutdown', 'session_start', 'session_tree', 'thinking_level_select', 'tool_call', 'tool_execution_end', 'tool_execution_start', 'tool_execution_update', 'tool_result', 'turn_end', 'turn_start', 'ui_prompt_end', 'ui_prompt_start', 'user_bash']);
const DELIVERIES = new Set([undefined, 'steer', 'followUp']);
const NOTICES = new Set([undefined, 'info', 'warning', 'error']);

const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const refuse = (why) => {
  process.stderr.write(`${why}\n`);
  process.exit(1);
};

/**
 * @param {unknown} factory what the extension exports as its default
 * @param {string} session the session id each handler's context names
 */
export async function hostPi(factory, session) {
  if (typeof factory !== 'function') refuse('the extension does not export a factory function as its default');
  const handlers = new Map();
  await factory(piFor(handlers));
  const ctx = contextOf(session);
  for await (const line of createInterface({ input: process.stdin })) {
    const event = JSON.parse(line);
    try {
      for (const handler of handlers.get(event.type) ?? []) await handler(event, ctx);
    } catch (error) {
      refuse(`the ${event.type} handler threw: ${error.stack}`);
    }
    if (event.type === 'session_shutdown') await startedAgain(factory, handlers, event.reason);
    say({ replayed: event.type });
  }
}

async function startedAgain(factory, handlers, reason) {
  handlers.clear();
  if (reason !== 'quit') await factory(piFor(handlers));
}

function piFor(handlers) {
  return {
    on(name, handler) {
      if (!PI_EVENTS.has(name)) refuse(`pi has no event ${JSON.stringify(name)}`);
      if (typeof handler !== 'function') refuse(`the handler for ${name} is no function`);
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    sendUserMessage(content, options = {}) {
      if (typeof content !== 'string' && !Array.isArray(content)) refuse('sendUserMessage takes a string or an array of contents');
      if (!DELIVERIES.has(options.deliverAs)) refuse(`sendUserMessage has no deliverAs ${JSON.stringify(options.deliverAs)}`);
      say({ sent: content, options });
      return Promise.resolve();
    },
  };
}

function contextOf(session) {
  return {
    sessionManager: { getSessionId: () => session },
    ui: {
      notify(message, type) {
        if (typeof message !== 'string' || !NOTICES.has(type)) refuse(`notify takes a message and a type of info, warning or error, not ${JSON.stringify([message, type])}`);
        say({ notified: message, type });
      },
    },
    hasUI: true,
  };
}
