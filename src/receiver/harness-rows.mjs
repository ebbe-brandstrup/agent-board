import { deepFrozen } from '../deep-frozen.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { SessionId } from '../session-id.mjs';
import { jsonObjectOrUndefined } from './json-object.mjs';
import { MAX_TEXT_BYTES } from '../text-limit.mjs';

/** The longest `timeout`, in seconds, Claude Code holds a hook for: its timer overflows past it and ends the hook at once. */
export const CLAUDE_HOOK_TIMEOUT_LIMIT_S = 2_147_483;

/** The capabilities every supported harness row must state. */
export const CAPABILITIES = Object.freeze([
  'woken-idle',
  'woken-busy',
  'read-settled',
  'event-answer-composed',
  'reachable-at-start',
  'reachable-on-resume',
  'bare-idle-launch',
  'bare-idle-resume',
  'told-identity',
  'replying-without-approval',
  'run-known',
  'session-end-known',
  'owners-conversation-kept',
]);

/** The distinct mechanism kinds an offered capability may name. */
export const MECHANISM_KINDS = Object.freeze(['events', 'instructed', 'stated', 'launch-rules']);

const SESSION = '{session}';
const TEXT = '{text}';

/**
 * How each harness takes a message into its session without anything typed, one row per harness. A
 * new harness is a new row: its hand-over is one of the two ways below, and what its model was
 * shown is read one of the three ways below.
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
 * `read` is where a door finds what the session's model was shown, whose framed messages it writes
 * read (`readOf`):
 * - `{ by: 'json', field }`: a JSON object on standard input holding the text in `field`, as Claude
 *   Code's and Codex's prompt hooks have it. An event that has no such field, such as a session
 *   starting, and no input at all, as a receiver started by hand has, carry none.
 * - `{ by: 'transcript' }`: a JSON object on standard input naming the conversation's transcript, how
 *   many steps it held when the model call began and the conversation's folder; the text is what that
 *   call showed the model since the board was last told of reads, a record the folder keeps
 *   (`shownToTheModel`), as agy's `PostInvocation` hook has it.
 * - `{ by: 'messages', field, request, answered }`: the conversation a model request carried, the
 *   `field` of the event named `request`, read once an event `answered` describes shows the model
 *   answered that request: the event named `answered.event` whose `answered.field` is a message of
 *   `answered.role` ending with one of `stopReasons` (`afterRequestEvent`), as pi's `context` and
 *   `message_end`. A message enters pi's conversation before a request carries it, so that shows nothing.
 *
 * `arms` is which events a door runs the receiver on arm one (`armsReceiver`): `{ by: 'every' }`, or
 * `{ by: 'message', field, role }`, where the event's message in `field` is `role`'s, as pi's user `message_start`.
 *
 * `session` is where a door learns its session, which the receiver records each hand-over under:
 * `{ from: 'event', field }` for the field of the JSON event on standard input, as Claude Code and
 * Codex give their hooks `session_id`, Codex's being the thread a message is queued on, so a Codex
 * thread is one session; `{ from: 'argument' }` for `--session`, which a pi extension gives from
 * its context's session manager (`ctx.sessionManager.getSessionId()`); and
 * `{ from: 'environment', name, field }` for a JSON object in the environment variable `name` whose
 * string `field` names the session, as agy sets `ANTIGRAVITY_SOURCE_METADATA` with `conversationId`
 * on every command its agent runs, so the receiver command is identical across conversations.
 *
 * `run` is where the receiver learns that its session starts a new run, one process of the harness
 * holding the session. A hand-over is recorded for one run, and a new run starts with none for what
 * the session has not read, since a hand-over made into an earlier process may have ended with it.
 * The run is recorded with the harness process the receiver runs under, its holder.
 * - `{ from: 'event', field, starts }`: the event on standard input starts a new run where its
 *   `field` is one of `starts`. Claude Code's SessionStart gives `source`: `startup`, `resume` and
 *   `fork` are a process taking up the conversation. `compact` happens in the live process, where
 *   an `asyncRewake` exit it was given may still land. `clear` gives the session a new id, which no
 *   hand-over is recorded under, so its run is new whatever `starts` says.
 * - `{ from: 'argument', starts }`: `--session-start` gives the reason of the harness's session
 *   start, and a new run starts where it is one of `starts`. A pi extension gives its
 *   `session_start` event's reason: `startup`, `new`, `resume` and `fork` take up a session, while
 *   `reload` reloads the extensions in the live process, whose session still holds what was handed.
 * - `{ from: 'process' }`: the run is the harness process. Every receiver keeps the run where the
 *   process it runs under holds it, and starts one anew where another does, as the wake record
 *   decides from the holder it was written with. agy gives no event or reason at a take-up, and
 *   writes a wake into its transcript only after the receiver that handed it has exited, so a
 *   process killed in between took the wake with it.
 * - `{ from: 'none' }`: the session is one run. `codex queue` queues a message on the thread, not in
 *   a process, so a hand-over made is held by the thread.
 *
 * `conversations` names what tells a receiver of another conversation of its harness process, whether it is there and whether
 * a turn runs in it, and where a conversation's own receiver records its attaching, where one process holds several, each with
 * a receiver: `agy` for agy's own folders and list (`agySays`, `agyAttached`), `none` where a process holds one conversation at
 * a time. A row whose process holds several and which offers no such word names `none` too, and the board's turn lease then
 * says when one has left (`hasLeft`).
 *
 * `armedByEvents` says whether the harness arms a receiver from the session's own events, giving it
 * the event on standard input, beside the synchronous `board-read` the same prompt event runs.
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
 * `earliestWake` is how long, in milliseconds from its start, a receiver of the row lives before it wakes its session.
 * agy lets a command run for the wait its agent gives (`RECEIVER_WAIT_MS`), and shows the model what it printed by then
 * and, once it ends, all it printed. A receiver that hands over within that wait and ends just after it would so have
 * its message shown twice, from one hand-over, and starting, looking and printing takes about as long as the wait. The
 * agy row is twice that wait, so its receiver prints only once agy has looked. A receiver that ended sooner after
 * printing would narrow the moment, not close it. No other harness shows what a receiver printed before it ends.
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
 * `hook` is how the harness runs its hooks. `waits`: whether it waits for the hook that starts a
 * receiver, and for its outputs to close, before the session goes on, as Codex does; such a receiver
 * goes on in a copy apart from its hook, which watches the harness process by its identity
 * (`processReading`). `output`: how a door answers on standard output and tells its user what they
 * must know: `value`, its JSON value, read by pi's extension and agy's plugin, the user told on
 * standard error and a refusal exiting 1; or `systemMessage`, nothing, or `{ systemMessage }` alone,
 * exit 0, which Claude Code and Codex show from a hook they wait on. Codex shows of a hook that exits
 * 1 only that it failed, and fails one whose output holds a key it does not know; Claude Code gives a
 * prompt hook's other output to its model, and both give it what a prompt hook prints as `additionalContext`.
 *
 * `turns` is how the harness keeps its own record of its turns, which says what a person typed and which
 * turns ended: `kept` the kind of record (`TURN_SOURCES`), and `prompted` the events at which what a prompt
 * needs is told to its agent.
 *
 * `capabilities` states, for each capability in `CAPABILITIES`, either `{ kind, proofs }`, where
 * `kind` is one of `MECHANISM_KINDS` and `proofs` names one or more criterion ids carried by test
 * titles, or `{ offered: false, reason }`, where `reason` is a non-empty explanation of why the
 * harness does not offer it.
 */
export const HARNESS_ROWS = Object.freeze({
  claude: row({
    handOver: { by: 'exit', stream: 'stderr', status: 2 },
    read: { by: 'json', field: 'prompt' },
    arms: { by: 'every' },
    session: { from: 'event', field: 'session_id' },
    run: { from: 'event', field: 'source', starts: ['startup', 'resume', 'fork'] },
    conversations: 'none',
    armedByEvents: true,
    background: { by: 'env', name: 'CLAUDE_CODE_ENTRYPOINT', only: ['cli', null] },
    ends: { by: 'event', name: 'SessionEnd', field: 'reason', only: ['prompt_input_exit', 'other'] },
    events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended', StopFailure: 'turn-ended' },
    eventName: { from: 'event', field: 'hook_event_name' },
    maxBytes: 50_000,
    lineEndBytes: 1,
    earliestWake: 0,
    longestWait: (CLAUDE_HOOK_TIMEOUT_LIMIT_S - 60) * 1000,
    hook: { waits: false, output: 'systemMessage' },
    turns: { kept: 'claude', prompted: ['UserPromptSubmit'] },
    capabilities: {
      'woken-idle': { kind: 'events', proofs: ['CAP1'] },
      'woken-busy': { kind: 'events', proofs: ['CAP2'] },
      'read-settled': { kind: 'events', proofs: ['CAP3'] },
      'event-answer-composed': { offered: false, reason: 'each hook runs a dedicated door command rather than sharing one composed event answer' },
      'reachable-at-start': { kind: 'events', proofs: ['CAP1'] },
      'reachable-on-resume': { kind: 'events', proofs: ['CAP1'] },
      'bare-idle-launch': { kind: 'events', proofs: ['CAP1'] },
      'bare-idle-resume': { kind: 'events', proofs: ['CAP1'] },
      'told-identity': { kind: 'stated', proofs: ['A9'] },
      'replying-without-approval': { kind: 'stated', proofs: ['A19'] },
      'run-known': { kind: 'events', proofs: ['A15'] },
      'session-end-known': { kind: 'events', proofs: ['CAP1'] },
      'owners-conversation-kept': { kind: 'events', proofs: ['A41'] },
    },
  }),
  pi: row({
    handOver: { by: 'exit', stream: 'stdout', status: 0 },
    read: { by: 'messages', field: 'messages', request: 'context', answered: { event: 'message_end', field: 'message', role: 'assistant', stopReasons: ['stop', 'length', 'toolUse'] } },
    arms: { by: 'message', field: 'message', role: 'user' },
    session: { from: 'argument' },
    run: { from: 'argument', starts: ['startup', 'new', 'resume', 'fork'] },
    conversations: 'none',
    armedByEvents: false,
    background: { by: 'always' },
    ends: { by: 'event', name: 'session_shutdown', field: 'reason', only: ['quit'] },
    events: { agent_start: 'turn-started', turn_start: 'in-turn', agent_settled: 'turn-ended' },
    eventName: { from: 'argument' },
    maxBytes: MAX_TEXT_BYTES,
    lineEndBytes: 1,
    earliestWake: 0,
    longestWait: Infinity,
    hook: { waits: false, output: 'value' },
    turns: { kept: 'pi', prompted: ['before_agent_start', 'input'] },
    capabilities: {
      'woken-idle': { kind: 'events', proofs: ['CAP1'] },
      'woken-busy': { kind: 'events', proofs: ['CAP2'] },
      'read-settled': { kind: 'events', proofs: ['CAP3'] },
      'event-answer-composed': { offered: false, reason: 'each hook runs a dedicated door command rather than sharing one composed event answer' },
      'reachable-at-start': { kind: 'events', proofs: ['CAP1'] },
      'reachable-on-resume': { kind: 'events', proofs: ['CAP1'] },
      'bare-idle-launch': { kind: 'events', proofs: ['CAP1'] },
      'bare-idle-resume': { kind: 'events', proofs: ['CAP1'] },
      'told-identity': { kind: 'stated', proofs: ['A9'] },
      'replying-without-approval': { kind: 'stated', proofs: ['A19'] },
      'run-known': { kind: 'events', proofs: ['A15'] },
      'session-end-known': { kind: 'events', proofs: ['CAP1'] },
      'owners-conversation-kept': { kind: 'events', proofs: ['A41'] },
    },
  }),
  codex: row({
    handOver: { by: 'command', argv: ['codex', 'queue', '--thread', SESSION, '--message', TEXT] },
    read: { by: 'json', field: 'prompt' },
    arms: { by: 'every' },
    session: { from: 'event', field: 'session_id' },
    run: { from: 'none' },
    conversations: 'none',
    armedByEvents: false,
    background: { by: 'always' },
    ends: { by: 'none' },
    events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended', Interrupt: 'turn-ended' },
    eventName: { from: 'event', field: 'hook_event_name' },
    maxBytes: 100_000,
    lineEndBytes: 1,
    earliestWake: 0,
    longestWait: Infinity,
    hook: { waits: true, output: 'systemMessage' },
    turns: { kept: 'codex', prompted: ['UserPromptSubmit'] },
    capabilities: {
      'woken-idle': { kind: 'events', proofs: ['CAP1'] },
      'woken-busy': { kind: 'events', proofs: ['CAP2'] },
      'read-settled': { kind: 'events', proofs: ['CAP3'] },
      'event-answer-composed': { offered: false, reason: 'each hook runs a dedicated door command rather than sharing one composed event answer' },
      'reachable-at-start': { offered: false, reason: 'Codex runs SessionStart only at the first prompt, not at launch' },
      'reachable-on-resume': { kind: 'events', proofs: ['CAP1'] },
      'bare-idle-launch': { offered: false, reason: 'Codex fires no hook on a bare launch until the first prompt' },
      'bare-idle-resume': { offered: false, reason: 'Codex fires no hook on a bare resume until the first prompt' },
      'told-identity': { kind: 'stated', proofs: ['A9'] },
      'replying-without-approval': { kind: 'stated', proofs: ['A19'] },
      'run-known': { kind: 'stated', proofs: ['A15'] },
      'session-end-known': { kind: 'events', proofs: ['CAP1'] },
      'owners-conversation-kept': { kind: 'events', proofs: ['A41'] },
    },
  }),
  agy: row({
    handOver: { by: 'exit', stream: 'stdout-alone', status: 0 },
    read: { by: 'transcript' },
    arms: { by: 'every' },
    session: { from: 'environment', name: 'ANTIGRAVITY_SOURCE_METADATA', field: 'conversationId' },
    run: { from: 'process' },
    conversations: 'agy',
    armedByEvents: false,
    background: { by: 'always' },
    ends: { by: 'none' },
    events: { PreInvocation: 'turn-started', PostInvocation: 'in-turn', Stop: 'turn-ended' },
    eventName: { from: 'argument' },
    maxBytes: 9_500,
    lineEndBytes: 2,
    earliestWake: 1_000,
    longestWait: Infinity,
    hook: { waits: false, output: 'value' },
    turns: { kept: 'agy', prompted: ['PreInvocation'] },
    capabilities: {
      'woken-idle': { kind: 'events', proofs: ['CAP1'] },
      'woken-busy': { kind: 'events', proofs: ['CAP2'] },
      'read-settled': { kind: 'events', proofs: ['CAP3'] },
      'event-answer-composed': { kind: 'stated', proofs: ['A6', 'A7'] },
      'reachable-at-start': { kind: 'instructed', proofs: ['A8', 'A22'] },
      'reachable-on-resume': { kind: 'instructed', proofs: ['A8', 'A23'] },
      'bare-idle-launch': { offered: false, reason: 'agy fires no hook on a bare launch until the first prompt (R1)' },
      'bare-idle-resume': { offered: false, reason: 'agy fires no hook on a bare resume until the first prompt (R2)' },
      'told-identity': { kind: 'instructed', proofs: ['A9'] },
      'replying-without-approval': { kind: 'launch-rules', proofs: ['A19', 'A19a', 'A19b', 'A20', 'A21', 'A24'] },
      'run-known': { kind: 'events', proofs: ['A15', 'A16', 'A17', 'A17b', 'A17c', 'A25'] },
      'session-end-known': { offered: false, reason: 'agy runs no SessionEnd hook and ends its background commands with itself on /exit or closed window; kill -9 is caught by the receiver parent watch (KNOWN_LIMITATIONS.md)' },
      'owners-conversation-kept': { kind: 'events', proofs: ['A41'] },
    },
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
  environment: ({ name, field }, { argument, env }) => {
    if (argument !== undefined) throw new BoardRefusal('bad-invocation', `this harness gives its session in ${name}'s ${JSON.stringify(field)}, so the door takes no --session`);
    const raw = env?.[name];
    if (typeof raw !== 'string' || raw === '') throw new BoardRefusal('bad-invocation', `this harness gives its session in ${name}'s ${JSON.stringify(field)}, and ${name} is not set`);
    const parsed = jsonObjectOrUndefined(raw);
    if (parsed === undefined) throw new BoardRefusal('bad-invocation', `this harness gives its session in ${name}'s ${JSON.stringify(field)}, and ${name} is not a JSON object`);
    const session = parsed[field];
    if (typeof session !== 'string') throw new BoardRefusal('bad-invocation', `this harness gives its session in ${name}'s ${JSON.stringify(field)}, and it has no string ${JSON.stringify(field)}`);
    return session;
  },
};

/**
 * @param {object} harness
 * @param {{ input: string, argument?: string, env?: Record<string, string | undefined> }} given
 *   what the event gave on standard input, `--session`, and the command's environment
 * @returns {SessionId} the session the event is of, from where the row says it comes
 * @throws {BoardRefusal} `bad-invocation` where the row's session source is unknown, where that
 *   place gives none or no session id, or where `--session` is given to a row whose session comes
 *   from its event or environment
 */
export function sessionOf(harness, given) {
  const from = harness?.session?.from;
  if (!Object.hasOwn(SESSION_SOURCES, from)) {
    throw new BoardRefusal('bad-invocation', `unknown session source ${JSON.stringify(from)}`);
  }
  return SessionId.parse(SESSION_SOURCES[from](harness.session, given));
}

const NEW_RUN = Object.freeze({ keptForItsHolder: false });
const RUN_OF_ITS_PROCESS = Object.freeze({ keptForItsHolder: true });

/** How a receiver learns whether its session starts a new run, from each place a row may name. */
const RUN_SOURCES = {
  event: ({ field, starts }, { input, sessionStart }) => {
    if (sessionStart !== undefined) throw new BoardRefusal('bad-invocation', `this harness says a new run starts in its event's ${JSON.stringify(field)}, so the receiver takes no --session-start`);
    return starts.includes(jsonObjectOrUndefined(input)?.[field]) ? NEW_RUN : undefined;
  },
  argument: ({ starts }, { sessionStart }) => (starts.includes(sessionStart) ? NEW_RUN : undefined),
  process: (source, { sessionStart }) => {
    if (sessionStart !== undefined) throw new BoardRefusal('bad-invocation', 'this harness holds each session in one run per process, so the receiver takes no --session-start');
    return RUN_OF_ITS_PROCESS;
  },
  none: (source, { sessionStart }) => {
    if (sessionStart !== undefined) throw new BoardRefusal('bad-invocation', 'this harness holds each session in one run, so the receiver takes no --session-start');
    return undefined;
  },
};

/**
 * @param {object} harness
 * @param {{ input: string, sessionStart?: string }} given what the event gave on standard input, and `--session-start`
 * @returns {{ keptForItsHolder: boolean } | undefined} the run the receiver starts, from where the row
 *   says: a new one, or one kept while the harness process holding it is the receiver's own; undefined
 *   where the session's run goes on
 * @throws {BoardRefusal} `bad-invocation` where `--session-start` is given to a row that does not take it
 */
export function runStartOf(harness, given) {
  const from = harness?.run?.from;
  if (!Object.hasOwn(RUN_SOURCES, from)) {
    throw new BoardRefusal('bad-invocation', `unknown run source ${JSON.stringify(from)}`);
  }
  return RUN_SOURCES[from](harness.run, given);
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
 * events arm it, or where its row takes its session, its run or the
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
 * its session or its end's reason from there. A row whose door takes none of them from standard
 * input, as agy takes its event from `--event` and its session from the environment
 * (`ANTIGRAVITY_SOURCE_METADATA`), gives nothing there, and a door that waited on standard input
 * would wait on a process that may never close it.
 *
 * @param {object} harness
 * @returns {boolean}
 */
export function stateDoorReadsEvent(harness) {
  return [harness.session, harness.eventName].some(fromTheEvent) || harness.ends.by === 'event';
}

/**
 * What an event means to its member's record, by the name its harness gives it.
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

/** A row, frozen through every value it holds, so no door can change what another reads. */
function row(fields) {
  return deepFrozen(fields);
}
