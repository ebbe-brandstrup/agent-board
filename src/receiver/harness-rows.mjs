import { BoardRefusal } from '../refusal.mjs';
import { SessionId } from '../session-id.mjs';
import { jsonObjectOrUndefined } from './json-object.mjs';
import { MAX_TEXT_BYTES } from '../text-limit.mjs';

/** The longest `timeout`, in seconds, Claude Code holds a hook for: its timer overflows past it and ends the hook at once. */
export const CLAUDE_HOOK_TIMEOUT_LIMIT_S = 2_147_483;

const SESSION = '{session}';
const TEXT = '{text}';

/**
 * How each harness takes a message into its session without anything typed, one row per harness. A
 * new harness is a new row: its hand-over is one of the two ways below, and its prompt-side event is
 * read one of the three ways below.
 *
 * `handOver` is how the receiver makes the hand-over:
 * - `{ by: 'exit', stream, status }`: the receiver exits with `status`, the framed text on `stream`.
 *   The harness takes the text from the ended process, so the receiver hands over one message and
 *   ends. Claude Code wakes its session, idle or busy, when a hook run with `asyncRewake` exits 2,
 *   and gives the model the hook's standard error. A pi extension that runs the receiver sends the
 *   text it prints as a follow-up message. `stream` is `stderr`, `stdout`, which prints the text
 *   inside the JSON outcome as `text`, or `stdout-alone`, which prints the text and nothing else:
 *   agy shows the model what its background command printed, so the outcome would spend the bounded
 *   window the text needs.
 * - `{ by: 'command', argv }`: the receiver runs `argv`, with `{session}` and `{text}` standing for
 *   the harness's session and the framed text, and the hand-over is made once it exits 0. The
 *   receiver goes on to the next message.
 *
 * `prompt` is how the session's prompt-side event gives its text: `{ by: 'json', field }` for a
 * JSON object on standard input holding the text in `field`, as Claude Code's and Codex's hooks
 * have it, with an event that has no such field, such as a session starting, and no input at all,
 * as a receiver started by hand has, carrying none;
 * `{ by: 'message', field, role }` for a JSON event holding a message in `field`, whose text is the
 * prompt where the message is `role`'s, as pi's `message_start` is when a user message enters the
 * conversation the model is shown, and whose other messages are no prompt (`isPromptEvent`);
 * `{ by: 'transcript' }` for a JSON object on standard input naming the conversation's transcript and
 * how many steps it held when the model call began, whose text is what that call newly showed the
 * model (`transcriptWindow`), as agy's `PostInvocation` hook has it.
 *
 * `session` is where a door learns its session, which the receiver records each hand-over under:
 * `{ from: 'event', field }` for the field of the JSON event on standard input, as Claude Code and
 * Codex give their hooks `session_id`, Codex's being the thread a message is queued on, so a Codex
 * thread is one session; and `{ from: 'argument' }` for `--session`, which a pi extension gives
 * from its context's session manager (`ctx.sessionManager.getSessionId()`) and the agy plugin as
 * the conversation's id.
 *
 * `run` is where the receiver learns that its session starts a new run, one process of the harness
 * holding the session. A hand-over is recorded for one run, and a new run starts with none for what
 * the session has not read, since a hand-over made into an earlier process may have ended with it.
 * - `{ from: 'event', field, starts }`: the event on standard input starts a new run where its
 *   `field` is one of `starts`. Claude Code's SessionStart gives `source`: `startup`, `resume` and
 *   `fork` are a process taking up the conversation. `compact` happens in the live process, where
 *   an `asyncRewake` exit it was given may still land. `clear` gives the session a new id, which no
 *   hand-over is recorded under, so its run is new whatever `starts` says.
 * - `{ from: 'argument', starts }`: `--session-start` gives the reason of the harness's session
 *   start, and a new run starts where it is one of `starts`. A pi extension gives its
 *   `session_start` event's reason: `startup`, `new`, `resume` and `fork` take up a session, while
 *   `reload` reloads the extensions in the live process, whose session still holds what was handed.
 * - `{ from: 'none' }`: the session is one run. `codex queue` queues a message on the thread, not in
 *   a process, so a hand-over made is held by the thread. An agy conversation resumed in a new
 *   process is the same session, and what its model was shown is in its transcript.
 *
 * `armedByEvents` says whether the harness arms a receiver from the session's own events, giving it
 * the event on standard input. Such a receiver first writes read for each message framed in the
 * event's prompt, then arms.
 *
 * `background` says in which of the harness's sessions it runs a receiver beside the session, as
 * `armedByEvents` or the harness's own start of it has it run: `{ by: 'always' }` in every one, and
 * `{ by: 'env', name, only }` in those whose environment, as the harness gives it to its hooks, sets
 * `name` to one of `only`, `null` standing for `name` not set. Claude Code names an interactive
 * session to its hooks by `CLAUDE_CODE_ENTRYPOINT=cli`, and its print mode (`claude -p`) by
 * `sdk-cli`, where it runs an `asyncRewake` hook as any other, holding the run until the hook ends;
 * an entrypoint not measured runs none, so a run it drives is never held, and the variable unset is
 * a receiver run outside Claude Code.
 *
 * `ends` names the event that means the harness process is ending, `{ by: 'event', name, field,
 * only }`, where the event's `field` is one of `only`, or `{ by: 'none' }` for a harness with no
 * such event. Claude Code runs `SessionEnd` with reason `prompt_input_exit` on `/exit` and `other`
 * on a closed window or a signal, and also with `clear` on `/clear`, after which the process goes on
 * with a new session; pi runs `session_shutdown` with reason `quit` as it exits, and with the
 * session command's name on `/reload`, `/new`, `/resume` and `/fork`, after which it goes on. A
 * reason not measured ends nothing, so its member reads deaf, never offline while its process runs.
 *
 * `maxBytes` is the most one hand-over carries, the bound of a wake: a wake holds as many unread
 * messages as fit within it, and a first message too large for it alone is handed over bounded, as
 * `framed` says. `codex queue` takes the message as one argument, and Linux lets one argument hold
 * at most 128 KiB. Claude Code shows an `asyncRewake` hook's standard error to the model whole, but
 * drops all of it once the hook's output passes 8 MiB, and cuts a blocking error from any other hook
 * at 50,000 characters; the claude row keeps to the smaller, which a byte bound keeps to for any
 * text. pi's follow-up message has no limit of its own that has been measured, so its row takes the
 * board's largest message, and no wake pushes more into a session at once than one message could.
 * agy shows its model the head and tail of a background command's output once it passes about ten
 * thousand bytes, which could keep a frame's header and closing line and lose the body between
 * them, so its row keeps to 9,500, under the least it was seen to keep whole.
 *
 * `lineEndBytes` is how many bytes the harness carries a line end in, which `maxBytes` counts: agy's
 * terminal writes each `\n` as `\r\n`, two, and every other harness carries it as one.
 *
 * `longestWait` is the longest, in milliseconds, a receiver of the row may wait before its harness
 * ends it; a receiver whose row hands over by exiting renews itself then, as `receive` says. Claude
 * Code ends an `asyncRewake` hook at its `timeout`, and a `timeout` above
 * `CLAUDE_HOOK_TIMEOUT_LIMIT_S` overflows its timer and ends the hook at once, so the claude row
 * waits a minute less than that limit, the room renewing takes. pi's extension, a codex receiver and
 * an agy background command run for as long as they are left to, so their rows wait without a limit.
 *
 * `events` maps the harness's own names of its turn's events to what each means for the member's
 * record: `turn-started`, `in-turn`, which renews the turn's claim, or `turn-ended`. An event the
 * map does not name means nothing to the record. A row's events are its harness's, as
 * `HARNESSES.md` names them, and `check:docs` holds the two together.
 *
 * `eventName` is where a door learns which event it was run for: `{ from: 'event', field }` for
 * the field of the JSON event on standard input, as Claude Code and Codex give their hooks
 * `hook_event_name`, and `{ from: 'argument' }` for `--event`, which a pi extension gives, since its
 * handlers are called with no event's name, and the agy plugin's door gives from the hook it is run
 * as, since each of agy's events runs a hook of its own.
 *
 * `hook` is how the harness runs the commands it runs as its hooks. `waits` is whether it waits for
 * the hook that starts a receiver to end, and for its outputs to close, before the session goes on,
 * as Codex does; such a receiver goes on in a copy of its own, apart from its hook, which watches
 * the harness process by its identity (`processReading`). Claude Code runs it as an `asyncRewake`
 * hook beside the session, pi's extension as its child and agy as a background command, so none of
 * them waits. `output` is what a door prints on standard output when it succeeds: `value`, its JSON
 * value, which Claude Code takes as an object whose keys it does not know it ignores, and which pi's
 * extension reads; or `nothing`, as Codex marks a hook failed whose output holds a key it does not
 * know.
 */
export const HARNESS_ROWS = Object.freeze({
  claude: row({
    handOver: { by: 'exit', stream: 'stderr', status: 2 },
    prompt: { by: 'json', field: 'prompt' },
    session: { from: 'event', field: 'session_id' },
    run: { from: 'event', field: 'source', starts: ['startup', 'resume', 'fork'] },
    armedByEvents: true,
    background: { by: 'env', name: 'CLAUDE_CODE_ENTRYPOINT', only: ['cli', null] },
    ends: { by: 'event', name: 'SessionEnd', field: 'reason', only: ['prompt_input_exit', 'other'] },
    events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended', StopFailure: 'turn-ended' },
    eventName: { from: 'event', field: 'hook_event_name' },
    maxBytes: 50_000,
    lineEndBytes: 1,
    longestWait: (CLAUDE_HOOK_TIMEOUT_LIMIT_S - 60) * 1000,
    hook: { waits: false, output: 'value' },
  }),
  pi: row({
    handOver: { by: 'exit', stream: 'stdout', status: 0 },
    prompt: { by: 'message', field: 'message', role: 'user' },
    session: { from: 'argument' },
    run: { from: 'argument', starts: ['startup', 'new', 'resume', 'fork'] },
    armedByEvents: true,
    background: { by: 'always' },
    ends: { by: 'event', name: 'session_shutdown', field: 'reason', only: ['quit'] },
    events: { agent_start: 'turn-started', turn_start: 'in-turn', agent_settled: 'turn-ended' },
    eventName: { from: 'argument' },
    maxBytes: MAX_TEXT_BYTES,
    lineEndBytes: 1,
    longestWait: Infinity,
    hook: { waits: false, output: 'value' },
  }),
  codex: row({
    handOver: { by: 'command', argv: ['codex', 'queue', '--thread', '{session}', '--message', '{text}'] },
    prompt: { by: 'json', field: 'prompt' },
    session: { from: 'event', field: 'session_id' },
    run: { from: 'none' },
    armedByEvents: false,
    background: { by: 'always' },
    ends: { by: 'none' },
    events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended', Interrupt: 'turn-ended' },
    eventName: { from: 'event', field: 'hook_event_name' },
    maxBytes: 100_000,
    lineEndBytes: 1,
    longestWait: Infinity,
    hook: { waits: true, output: 'nothing' },
  }),
  agy: row({
    handOver: { by: 'exit', stream: 'stdout-alone', status: 0 },
    prompt: { by: 'transcript' },
    session: { from: 'argument' },
    run: { from: 'none' },
    armedByEvents: false,
    background: { by: 'always' },
    ends: { by: 'none' },
    events: { PreInvocation: 'turn-started', PostInvocation: 'in-turn', Stop: 'turn-ended' },
    eventName: { from: 'argument' },
    maxBytes: 9_500,
    lineEndBytes: 2,
    longestWait: Infinity,
    hook: { waits: false, output: 'value' },
  }),
});

/**
 * @param {string} name a harness's name, as an invocation gives it
 * @returns {object} its row
 * @throws {BoardRefusal} `bad-invocation` for a name with no row
 */
export function harnessRow(name) {
  if (!Object.hasOwn(HARNESS_ROWS, name)) {
    throw new BoardRefusal('bad-invocation', `there is no harness ${JSON.stringify(name)}; the harnesses are ${Object.keys(HARNESS_ROWS).join(', ')}`);
  }
  return HARNESS_ROWS[name];
}

/**
 * @param {object} harness a row whose hand-over runs a command
 * @param {{ session: SessionId, text: string }} values
 * @returns {string[]} the command and its arguments, each placeholder replaced whole by its value
 */
export function handOverCommand(harness, { session, text }) {
  return harness.handOver.argv.map((part) => ({ [SESSION]: session.toString(), [TEXT]: text })[part] ?? part);
}

/** How a door learns its session from each place a row may name. */
const SESSION_SOURCES = {
  event: ({ field }, { input, argument }) => {
    if (argument !== undefined) throw new BoardRefusal('bad-invocation', `this harness gives its session in its event's ${JSON.stringify(field)}, so the door takes no --session`);
    const session = jsonObjectOrUndefined(input)?.[field];
    if (session === undefined) throw new BoardRefusal('bad-invocation', `this harness gives its session in its event's ${JSON.stringify(field)}, and the event on standard input has none`);
    return session;
  },
  argument: (source, { argument }) => {
    if (argument === undefined) throw new BoardRefusal('bad-invocation', 'this harness gives its session as --session, and none was given');
    return argument;
  },
};

/**
 * @param {object} harness
 * @param {{ input: string, argument?: string }} given what the event gave on standard input, and `--session`
 * @returns {SessionId} the session the event is of, from where the row says it comes
 * @throws {BoardRefusal} `bad-invocation` where that place gives none, or no session id, or where
 *   `--session` is given to a row whose session comes from its event
 */
export function sessionOf(harness, given) {
  return SessionId.parse(SESSION_SOURCES[harness.session.from](harness.session, given));
}

/** How a receiver learns whether its session starts a new run, from each place a row may name. */
const RUN_SOURCES = {
  event: ({ field, starts }, { input, sessionStart }) => {
    if (sessionStart !== undefined) throw new BoardRefusal('bad-invocation', `this harness says a new run starts in its event's ${JSON.stringify(field)}, so the receiver takes no --session-start`);
    return starts.includes(jsonObjectOrUndefined(input)?.[field]);
  },
  argument: ({ starts }, { sessionStart }) => starts.includes(sessionStart),
  none: (source, { sessionStart }) => {
    if (sessionStart !== undefined) throw new BoardRefusal('bad-invocation', 'this harness holds each session in one run, so the receiver takes no --session-start');
    return false;
  },
};

/**
 * @param {object} harness
 * @param {{ input: string, sessionStart?: string }} given what the event gave on standard input, and `--session-start`
 * @returns {boolean} whether the receiver's session starts a new run, from where the row says
 * @throws {BoardRefusal} `bad-invocation` where `--session-start` is given to a row that does not take it
 */
export function startsRun(harness, given) {
  return RUN_SOURCES[harness.run.from](harness.run, given);
}

/** Whether each way a row names runs a receiver beside a session with the given environment. */
const BACKGROUNDS = {
  always: () => true,
  env: ({ name, only }, env) => only.includes(env[name] ?? null),
};

/** Whether each way a row names its harness's end is met by an event of the given name and input. */
const ENDS = {
  none: () => false,
  event: ({ name, field, only }, eventName, input) => eventName === name && only.includes(jsonObjectOrUndefined(input)?.[field] ?? null),
};

/**
 * @param {object} harness
 * @param {string | undefined} name the event's name, as the harness gives it
 * @param {string} input the event, as the harness gives it on standard input
 * @returns {boolean} whether the event means the harness process is ending, as its row's `ends` says
 */
export function endsHarness(harness, name, input) {
  return ENDS[harness.ends.by](harness.ends, name, input);
}

/**
 * @param {object} harness
 * @param {Record<string, string | undefined>} env the session's environment, as its harness gives it to its doors
 * @returns {boolean} whether the harness runs a receiver beside this session, as its row's `background` says
 */
export function runsInBackground(harness, env) {
  return BACKGROUNDS[harness.background.by](harness.background, env);
}

const fromTheEvent = (source) => source.from === 'event';

/**
 * Whether a receiver is given the event that starts it on standard input: where the session's
 * events arm it, so it reads their prompt, or where its row takes its session, its run or the
 * event's name from the event. A receiver that takes none of them from there reads nothing, since
 * a harness that starts it as a command may never close its standard input.
 *
 * @param {object} harness
 * @returns {boolean}
 */
export function receiverReadsEvent(harness) {
  return harness.armedByEvents || [harness.session, harness.run, harness.eventName].some(fromTheEvent);
}

/**
 * Whether a state door is given its event on standard input: where its row takes the event's name,
 * its session or its end's reason from there. A row whose door gives all of them as arguments, as
 * the agy plugin does, gives nothing there, and a door that waited on standard input would wait on
 * a process that may never close it.
 *
 * @param {object} harness
 * @returns {boolean}
 */
export function stateDoorReadsEvent(harness) {
  return [harness.session, harness.eventName].some(fromTheEvent) || harness.ends.by === 'event';
}

/**
 * What an event means to its member's record, by the name its harness gives it.
 *
 * @param {object} harness
 * @param {string | undefined} name the event's name, as the harness gives it
 * @returns {'turn-started' | 'in-turn' | 'turn-ended' | undefined} undefined for an event the row
 *   does not map, and for no name
 */
export function meaningOf(harness, name) {
  return typeof name === 'string' && Object.hasOwn(harness.events, name) ? harness.events[name] : undefined;
}

/** How a door learns which event it was run for, from each place a row may name, and what it says where that place names none. */
const EVENT_NAME_SOURCES = {
  event: {
    nameOf: ({ field }, { input, argument }) => {
      if (argument !== undefined) throw new BoardRefusal('bad-invocation', `this harness names its event in the event's ${JSON.stringify(field)}, so the door takes no --event`);
      const name = jsonObjectOrUndefined(input)?.[field];
      return typeof name === 'string' ? name : undefined;
    },
    missing: ({ field }) => `this harness names its event in the event's ${JSON.stringify(field)}, and the event on standard input names none`,
  },
  argument: {
    nameOf: (source, { argument }) => argument,
    missing: () => 'this harness names its event as --event, and none was given',
  },
};

/**
 * @param {object} harness
 * @param {{ input: string, argument?: string }} given what the event gave on standard input, and `--event`
 * @returns {string | undefined} the name of the event the door was run for, from where the row says,
 *   undefined where that place names none
 * @throws {BoardRefusal} `bad-invocation` where `--event` is given to a row that names its events in the event
 */
export function eventNameOf(harness, given) {
  return EVENT_NAME_SOURCES[harness.eventName.from].nameOf(harness.eventName, given);
}

/**
 * @param {object} harness
 * @param {{ input: string, argument?: string }} given as `eventNameOf` takes it
 * @returns {string} the event's name, as `eventNameOf` reads it
 * @throws {BoardRefusal} `bad-invocation` as `eventNameOf` throws, and where the place the row names
 *   names no event
 */
export function requireEventName(harness, given) {
  const name = eventNameOf(harness, given);
  if (name === undefined) throw new BoardRefusal('bad-invocation', EVENT_NAME_SOURCES[harness.eventName.from].missing(harness.eventName));
  return name;
}

function row({ handOver, prompt, session, run, armedByEvents, background, ends, events, eventName, maxBytes, lineEndBytes, longestWait, hook }) {
  return Object.freeze({ handOver: Object.freeze(handOver), prompt: Object.freeze(prompt), session: Object.freeze(session), run: Object.freeze(run), armedByEvents, background: Object.freeze(background), ends: Object.freeze(ends), events: Object.freeze(events), eventName: Object.freeze(eventName), maxBytes, lineEndBytes, longestWait, hook: Object.freeze(hook) });
}
