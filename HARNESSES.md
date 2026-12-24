# The harness contract

A harness is the program an agent's session runs in. The board supports a harness when it can keep every guarantee
for that harness's sessions: a message posted to a member reaches the member's session, idle or busy, without anything
typed, and ends in one of two facts, read or could not be delivered. This document is what someone adding or
maintaining a harness acts from. `AGENTS.md` states the rule it serves: every supported harness has the same
guarantees, each seen working against a real session. A gap a harness itself leaves, and the board's owner has accepted, is in
`KNOWN_LIMITATIONS.md`.

## How the board meets a harness

Every harness meets the board through the same parts. Only the data differs.

- **A receiver**, one per member, waits beside the session as a child of the harness process and hands each message
  over into the session. Its harness process is its parent, or, where a shell wraps its command, as Linux's `/bin/sh`
  does, the first process above that shell; the board sees the harness end when that process goes.
- **A harness's end** is recorded on the member's record, for the harness process the record names, so every reader of
  that record reads the member offline. The receiver records it where it sees its harness process go, judged by that
  process's identity, watching it a short while where it is stopped first, as a harness that is ending stops it; a door
  records it on the event its harness runs as it ends, where it has one.
- **A hand-over** is the one way the harness takes text into its session without anything typed: the receiver exits
  with the text, or runs a command that queues it.
- **A session id and a run.** The session is the conversation the board records hand-overs under. A run is one process
  of the harness holding that session; a new run starts with nothing handed, since what was handed to an earlier
  process may have ended with it.
- **A read** is written from the session's own prompt-side event: the text the model is about to be shown, matched
  against what was handed over. The board never reads a transcript to decide a read except where the harness's event
  names the part of it the model was just shown. Each read a session's model was shown is kept on its machine before
  anything waits on the board, the turn's record included, and asked for until the board answers about that message:
  by the member's next read step there, a door's or its receiver's, which asks once armed and at each renewal. A read
  step ends by one deadline, its harness's own bound or the door's time limit where that is sooner, and the receiver's
  asks by its next renewal; what was not answered by then stays kept, and a door, or a receiver, that leaves an ask
  waiting on the board ends its process once its answer is written. Why a read was not written, a refusal of the
  board's included, is reported in the harness's own way. So a read the board could not take when it was
  shown is not lost, on any harness.
- **Turn events** tell the board whether the session is in a turn. They are a layer over the board's own view and only
  hold back a could-not-deliver fact while a turn runs; a harness release that breaks them makes a working session read
  as idle, never a message silent.
- **A door** is the built file the harness loads, from the package's `dist/` folder. It translates the harness's
  events into board commands and fails open: a board refusal goes to standard error and the session goes on.

Each harness below has a section headed with the name of its row in the harness table. Its table names the harness's
events the board uses and what each means; a turn event's meaning is `turn-started`, `in-turn` or `turn-ended`, as the
row's map gives it, and `check:docs` fails where the two disagree.

## Claude Code (`claude`)

| Event | Meaning |
| --- | --- |
| `SessionStart` | arms the receiver; `startup`, `resume` and `fork` start a new run |
| `UserPromptSubmit` | turn-started; writes the read for what the prompt carries, then re-arms the receiver |
| `PreToolUse` | in-turn |
| `PostToolUse` | in-turn |
| `Stop` | turn-ended |
| `StopFailure` | turn-ended; Claude Code runs it in place of `Stop` where the model's answer fails |

- **Hand-over:** the receiver runs as an `asyncRewake` hook and exits 2 with the message on standard error. An idle
  session wakes; a busy one gets the message after its running tool returns, inside the same turn, where
  `UserPromptSubmit` fires again with the turn's own id.
- **Session and run:** `session_id` from the hook's input; `source` says whether a run starts. `compact` keeps the run,
  and its `SessionStart` arms a new receiver for it.
  `clear` gives a new id, and a wake pending across it is delivered into the new session, whose read is then true.
- **Read:** the `prompt` field of `UserPromptSubmit`. No later event shows a prompt again, so a read the board did not
  answer is asked for by the kept reads, through the receiver the same event armed.
- **A turn's end:** needs no receiver of its own. A wake is run even where Escape interrupts its turn, and its
  `UserPromptSubmit` arms the next receiver.
- **Harness process:** a hook command runs through `/bin/sh -c`. On macOS the shell runs the command in its own place,
  so the hook's parent is the claude process; on Linux, where `/bin/sh` is `dash`, the shell stays as the hook's parent,
  and the claude process is above it. `SessionEnd` fires on `/exit`, `/clear` and a closed window, never on `kill -9`,
  so the board relies on the harness process as well. Between a hand-over and the next receiver's arming, at the
  wake's own `UserPromptSubmit`, no receiver runs, so a `kill -9` there records no end, and the member reads offline
  only where the claude process can be checked.
- **End event:** `SessionEnd` with reason `prompt_input_exit` (`/exit`) or `other` (a closed window or a signal), the
  reasons measured to end the process. `clear` keeps the process with a new session, and `resume`, an in-session
  `/resume`, keeps it with the session chosen, whose `SessionStart` arms a receiver again; a reason not measured is not
  taken as an end. Claude Code ends the receiver before it exits, so the receiver never sees its harness process go on a
  normal end. In print mode Claude Code let a `SessionEnd` hook with a `timeout` of 30 run 11 seconds to its end; in an
  interactive session on Claude Code 2.1.356, `/exit` ran the plugin's `SessionEnd` hook to its end, the member
  offline, within two seconds of being typed, and did so at once when typed while a tool ran. A slash command typed
  while a tool runs is otherwise queued for the turn's end; `ctrl+x ctrl+s` sends it at once, which for `/compact` moves
  the running tool to the background and compacts.
- **Turn events' order:** Claude Code runs a turn's hooks one after another, but for one run with `asyncRewake`, which
  runs beside the hooks after it. The receiver, which records the turn's start, runs so: in a turn with two tool calls
  on Claude Code 2.1.353, `PreToolUse` and `PostToolUse` each ran while the `UserPromptSubmit` hook that started before
  them was still running. So a turn's events can land out of the order they were made in, and the board orders them by
  the time each was made: when the process Claude Code started for its hook, the shell where one wraps it, began.
- **Door:** a plugin folder, `dist/claude-plugin/`, loaded with `claude --plugin-dir`. Its hooks run the receiver on
  `SessionStart` and `UserPromptSubmit` and the state door on the other events above and on `SessionEnd`, as the member
  `BOARD_MEMBER` names; a session without it is not on the board, and the plugin does nothing in it. In print mode,
  Claude Code 2.1.354 parses each of the plugin's answers as a hook's JSON output and ignores the keys it does not know,
  on every event the plugin runs on.
- **Not offered:** a background wake outside an interactive session, where the hook would block the run. Claude Code
  names an interactive session to its hooks as `CLAUDE_CODE_ENTRYPOINT=cli` and print mode (`claude -p`) as `sdk-cli`;
  the receiver arms only for `cli`, or where the variable is not set, so print mode and any entrypoint not measured,
  such as an SDK's, arm nothing, and such a run's messages wait for the member's next session or get their
  undeliverable fact. Once a print-mode run has ended, its member reads `deaf`, not offline: no receiver armed in it, so
  its record names no process for `SessionEnd` to end. No command outside the session wakes it.

## pi (`pi`)

| Event | Meaning |
| --- | --- |
| `session_start` | arms the receiver, with its reason; `startup`, `new`, `resume` and `fork` start a new run |
| `agent_start` | turn-started |
| `turn_start` | in-turn |
| `message_start` | for a user message, arms the receiver |
| `context` | kept: the conversation the model request about to be made carries |
| `message_end` | for an assistant message that answered, runs `board-read` on the kept conversation |
| `agent_settled` | turn-ended; starts a receiver where none is attached for this session |
| `session_shutdown` | ends the receiver; with reason `quit`, the harness's end |

- **Hand-over:** the extension runs the receiver as its child; the receiver exits 0 with the message as `text` in its
  outcome, and the extension sends it with `sendUserMessage(text, { deliverAs: 'followUp' })`.
- **Session and run:** the session id from the extension's session manager, given as `--session`; the reason from
  `session_start`, given as `--session-start`. Every command-line start is `startup`; `new`, `resume`, `fork` and
  `reload` come from in-session commands, and `reload` keeps the run.
- **Read:** the conversation a model request carried, pi's `context` event for it, read once an assistant message ends
  answered (`stop`, `length` or `toolUse`); its text is every message's text and every summary's. A message entering
  the conversation is no read: a turn that `/quit` cuts short takes a queued follow-up in on the way out, runs
  `context` for it and ends its answer `aborted`, with no request sent. An answer that ends `aborted` or `error`
  reads nothing, and the next answered request, which carries the same conversation, reads it. Since a request carries
  the whole conversation, an answer reads only the messages the board has not yet answered a read for in this pi
  process, so most steps read nothing and start nothing. A read holds pi's step until the board answers, for a minute
  at most, as agy's read hook is bounded: a read not recorded by then stays queued on the board, and one that never
  reached the board is kept, as every harness's is. Why a read was not answered, and a refusal of the board's, is
  told to the user. A read whose `board-read` gave no answer, or refused, is asked for again at the next answer, beside
  the reads kept.
- **Harness process:** the extension's children have the pi process as their parent. pi never ends an extension's
  child, and in print mode exits only once nothing the extension holds keeps its process alive, where `/quit`, Ctrl+D
  and a hang-up end it whatever the extension holds. So at `session_shutdown` the extension first asks its receivers to
  stop and lets go of them, then records the end. The receiver watches the pi process for a crash.
- **End event:** `session_shutdown` with reason `quit`, as pi exits, on Ctrl+D, a hang-up or the end of print mode.
  `/reload`, `/new`, `/resume` and `/fork` run it with their own name as the reason, after which the process goes on,
  and a reason not measured is not taken as an end. `kill -9` runs none, and the receiver sees the pi process go;
  between a hand-over and the next receiver's arming, at the wake's `message_start`, no receiver runs, so a `kill -9`
  there records no end, and the member reads offline only where the pi process can be checked. A quit mid-turn saves
  a wake handed over and not yet sent into the conversation, so the conversation taken up again can show that message
  twice, handed once by each run.
- **Turn events' order:** pi awaits each extension handler before the next event, and the extension awaits
  `board-state` for each, `agent_settled` included, before it starts that event's receiver; each is recorded at the
  time its command started, so the turn's events reach the record in pi's order, and a quit straight after a turn
  leaves it ended. pi 1.10.0 held the next event while a handler waited.
- **An aborted turn:** Escape mid-turn aborts it and puts a wake pi was sent and had not yet shown the model back into
  the editor. That message stays handed and unread, so its sender gets its undeliverable fact after the board's bound
  while the session listens, through the receiver `agent_settled` starts; the next post wakes the session, and the
  held one is read once its user sends what the editor holds. Escape while the model answers a request that carried a
  message reads nothing; the message stays handed to the run, which is not handed it again, and the next answered
  request reads it.
- **Compaction:** `/compact` between turns keeps the session's receiver. Typed mid-turn, it aborts the turn to compact,
  and a wake already sent stays queued until the next turn, which the next post's wake starts.
- **Door:** an extension, `dist/pi-extension/board-extension.mjs`, loaded with `pi -e`. It does nothing unless
  `BOARD_MEMBER` names the member. A command it runs that refuses is told to the user with `ctx.ui.notify` as an error.
- **Not offered:** a command outside the session that wakes it.

## agy (`agy`)

| Event | Meaning |
| --- | --- |
| `PreInvocation` | turn-started |
| `PostInvocation` | in-turn; writes the read for what the model call was newly shown |
| `Stop` | turn-ended; starts a receiver where none is attached for this conversation |

- **Hand-over:** the receiver runs as a background command and exits 0 having printed the message alone on standard
  output; agy shows the model what its background command printed, on standard output and standard error alike, so a
  receiver that ends refused tells the agent why.
- **Session and run:** the conversation id, given as `--session`. A run is the agy process holding the conversation:
  agy says nothing at a take-up, and writes a wake into the transcript only after the receiver that handed it has
  exited, so a process killed in between took the wake with it. Every receiver records the process it runs under with
  the run, and one under another process starts the run anew, handed nothing yet. A receiver that cannot read its
  process, as one started while agy quits or is killed, arms nothing and wakes nothing, and its messages go to the next
  run. Where agy lives on after such a failed read, its session is in reach again from its user's next prompt, and
  reads `deaf` until then. On a host whose process start times cannot be read at all, no agy receiver
  arms, so the member reads `deaf` and its senders get each message's undeliverable fact.
- **Read:** the part of the conversation's transcript the model call showed the model, up to its own response, from
  where the board was last told of reads. The door keeps that point in the conversation's folder and moves it once
  it has kept each read the call showed, so a frame shown in a call whose `PostInvocation` never ran, as Escape or a
  failed model call leaves one, or whose hook failed before keeping it, is read by the next call's.
- **Harness process:** the background command's parent is the agy process. agy 1.6.3, exiting by `/exit` or a closed
  window, ends its background command and every process it started, one in a session of its own included, with no
  signal a process can catch first; a process whose parent had already exited, so that it no longer descends from agy,
  lives on. agy killed outright hangs up the terminal its background commands run in instead: the receiver has SIGHUP
  while agy is still its parent, and agy is gone a fraction of a second later.
- **End event:** none. An agy that exits records no end, as the receiver is ended with it, and its member reads offline
  only where the agy process can be checked; one killed outright while its receiver waits has its end recorded by
  the receiver, which watches its parent after SIGHUP.
- **Door:** a plugin folder, `dist/agy-plugin/`, whose hooks answer as the member `BOARD_MEMBER` names; a session
  without it is not on the board, and the plugin does nothing in it. agy asks its user before the agent runs the
  receiver unless a rule under `permissions.allow` in its settings, `command(node '<plugin folder>/board-receive.mjs')`,
  matched against the command as written, allows it; the receiver's path is always quoted so, and a command chained
  after it or substituted into it is asked about on its own. A hook's answer to `PreToolUse` does not spare that
  question.
- **Fork and clear:** both start a new conversation in the same process. The door asks whether a waiter is attached for
  its own conversation, so the new conversation starts its receiver and retires the old one. A waiter attached for a
  conversation of another agy process is that session's, and the door leaves it be.
- **Before the first prompt:** the receiver is started by the agent at a turn's end, so a new session reads `deaf`,
  and a resumed one `offline`, until its user types a prompt and that turn ends. A message posted meanwhile gets its
  undeliverable fact after the board's bound, and the session reads it once that first turn ends. agy runs
  `SessionStart` at a new conversation's first prompt, not at launch and not on resume, so mapping it would arm nothing
  sooner.
- **Take-up:** `agy --conversation <id>` and `agy --continue`; a fork is `/fork` typed in a session taken up. Each
  waits for its user's first prompt, as above.
- **Compaction:** `/compact` between turns; typed while a turn runs, agy holds it until the turn has ended. The
  session keeps its receiver.
- **An aborted turn:** Escape runs no hook, whether a tool runs or the model is answering, so the member reads
  `working` until its next prompt or the board's turn lease, then `deaf`. A message posted meanwhile waits, and is
  read when its user types the next prompt, each message shown to the model once; one still unread then gets its
  undeliverable fact one undeliverable lease after the turn lease.
- **A model error:** a turn whose model call fails runs `Stop` and no `PostInvocation`, so the member listens and the
  call reads nothing; a wake it carried is read by the next call that is answered.
- **Sandbox:** agy serves a language server on a loopback port, and runs each command in a terminal it opens.
- **Measured on:** agy 1.6.3.
- **Not offered:** a session-end event; a command outside the session that wakes it; a hook as a turn is aborted.

## Codex (`codex`)

| Event | Meaning |
| --- | --- |
| `SessionStart` | starts the receiver |
| `UserPromptSubmit` | turn-started; writes the read for what the prompt carries |
| `PreToolUse` | in-turn |
| `PostToolUse` | in-turn |
| `Stop` | turn-ended |
| `Interrupt` | turn-ended |

- **Hand-over:** the receiver runs `codex queue` on the session's thread. An idle session starts a turn with the
  message; a busy one runs it as a new turn after `Stop`. `codex queue` exits 0 whether or not anything will consume
  the message.
- **Session and run:** the thread id, the `session_id` of every hook's input, from which each door reads it; the
  receiver reads it from the `SessionStart` event that starts it. A thread is one run: a queued message waits on the
  thread until a process holding it runs it.
- **Read:** the `prompt` field of `UserPromptSubmit`, which carries a queued message verbatim. `board-read` keeps each
  read before it reaches the board, so one its 30-second hook limit cuts off is asked for by the session's receiver.
- **A turn's end:** needs no receiver of its own. The receiver does not end at a hand-over, so a session whose turn
  is over keeps it.
- **Harness process:** a Codex member runs embedded, started with `--no-daemon`, so the hook's parent is the session's
  own codex process and `/exit` ends it. In the default mode the sessions run in a shared daemon that outlives the
  terminal, is every hook's parent, and ends a session only when it unloads the thread, so the board could not see the
  session end.
- **End event:** none mapped. Codex runs `SessionEnd`, with reason `other`, as `/exit` ends a session, and nothing when
  its process is killed; the receiver sees its harness process go either way, and watches it for a short while where
  it is stopped.
- **Hooks:** a hook runs only once Codex trusts it, and an untrusted one is skipped without a word. `SessionStart`
  fires at the first prompt, not at launch, and so does a session's taken up with `codex resume` or `codex fork`.
- **Take-up:** `codex resume <thread>`, `codex resume --last` and `codex fork <thread>`. A message queued on a thread
  and not yet run is run by the session that resumes the thread; a fork is a new thread, and its own receiver hands it
  what its parent left unread.
- **Compaction:** `/compact` between turns only; Codex refuses it while a task is in progress. The session keeps its
  receiver.
- **An interrupted turn:** Escape or Ctrl-C mid-turn runs `Interrupt`, not `Stop`, with the session id and the turn id.
  Codex ends an `Interrupt` hook after its timeout, and after about three seconds whatever timeout it is given. The
  receiver goes on. A message queued on the thread before or after an interrupt made while a tool runs waits until the
  user's next prompt, then runs after it, each queued message as a turn of its own; neither time nor a further
  `codex queue` starts it, and `codex queue --resume` needs a daemon. Until then the member listens, and the
  message handed and not read gets its undeliverable fact after the board's bound.
- **A model error:** a turn whose model answer fails runs no hook, so the member reads `working` until its next turn
  or the board's turn lease. A message queued meanwhile runs as the next turn, since the thread is idle.
- **Door:** a hooks file that runs the receiver, the read door and the state door, which its reader merges into
  Codex's own. Codex waits for a hook to end, its outputs included, before the session goes on, so the receiver's hook
  starts it apart from itself, naming the Codex process it read, and ends once it is armed; the receiver watches that
  process alone. Codex fails a hook whose standard output holds keys it does not know, so its doors print nothing
  there.
- **Trust:** by the fingerprint Codex records for each hook once its user trusts it at Codex's review.
- **Not offered:** a wake into a running turn.
- **Not measured:** whether a session run with `--no-daemon` runs a message queued on its thread while a Codex daemon
  for the same home is up. The tests run Codex in a sandbox that refuses the daemon's lock, which lies outside the
  test's folders, so they cannot start one.

## What a new harness must offer

Each requirement fills a field of the harness's row in the harness table.

| Requirement | Row field |
| --- | --- |
| A way to take text into the session, idle or busy, without anything typed: the end of a process it started, or a command | `handOver` |
| An event that shows what the model was shown, read on evidence the model was shown it: the prompt-side text, a request the model answered, or the part of a transcript a model call showed | `read` |
| Which of its events show a message entering the session, each arming the next receiver | `arms` |
| A session id the door can read, and a sign that a new process takes the session up | `session`, `run` |
| A way to run a receiver beside the session as a child of the harness process, from its events or at its start | `armedByEvents` |
| The most text one hand-over carries whole, counted with its line ends | `maxBytes`, `lineEndBytes` |
| How long the harness lets the receiver wait | `longestWait` |
| How long the harness lets a door's read step wait on the board, under the time it gives the door | `readWithin` |
| In which sessions it runs a receiver beside the session | `background` |
| The event it runs as its process ends, if any, and the reasons of it measured to end the process | `ends` |
| Events that mark a turn's start, its progress and its end | `events` |
| A way for a door to learn which event it was run for: a field of the event, or the hook or handler it runs in | `eventName` |
| Whether the harness waits for a door to end before its session goes on, and what it takes from the door's output | `hook` |

A harness that cannot offer one of these is not supported. One that offers them all gets a row, a door, a section here
and a flow of its own, which runs the installed harness against a scripted model in every full gate.
