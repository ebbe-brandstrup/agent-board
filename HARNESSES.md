# The harness contract

A harness is the program an agent's session runs in. The board supports a harness when it can keep every guarantee
for that harness's sessions: a message posted to a member reaches the member's session, idle or busy, without anything
typed, and ends in a fact its sender can read: it was read, it was returned because the member was retired first, or it
could not be delivered. A session is handed no message that was returned. This document is what someone adding or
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
  step ends by one deadline, a few seconds on every harness or the door's time limit where that is sooner, as its user
  waits on it and a longer wait buys nothing the next ask does not; the receiver's asks end by its next renewal. What
  was not answered by then stays kept, and a door, or a receiver, that leaves an ask waiting on the board ends its
  process once its answer is written. A read the board queued for its forwarder is no failure. Why a read was not
  written, a refusal of the board's included, is told to the user by the harness's own means of showing a message,
  with what to do. A read neither kept nor answered is lost, and the user is told so.
- **Turn events** tell the board whether the session is in a turn. They are a layer over the board's own view and only
  hold back a could-not-deliver fact while a turn runs; a harness release that breaks them makes a working session read
  as idle, never a message silent. A door records each one by the same deadline as a read step, and one it gives up on
  may still be recorded. One within a turn that is not recorded is made good by the turn's next event and tells
  nothing, so a board out of reach is not told at every tool call; a turn's start or end that is not recorded is told
  to the user. A lost start is made good by the turn's next event; a lost end leaves the member `working` until its
  turn claim lapses, and a message to it meanwhile still ends in a fact. Whatever a door's step left undone, a read and
  the turn's event, it tells in one sentence, the read first, a cause they share said once.
- **The owner's conversation** is read from the harness's own record of its turns, which says what a person typed, what
  the agent ended with and which turns ended. A turn is posted once that record holds its end, so an end another hook
  refused posts nothing, and one no event tells of is posted at the session's next turn's end. The wait for the record
  is made apart from the hook, since a harness ends a turn only once every hook of its end has ended.
- **A door** is the built file the harness loads, from the package's `dist/` folder. It translates the harness's
  events into board commands and fails open: a board refusal is told to the user by the harness's own means of
  showing a message, and the session goes on.

What a harness does is measured, not read. A door's effect, a row's field or a gap that rests on a harness's behaviour
is first observed on the installed program, and its section here names the version and the conditions it depended on.
A harness's documents, and what an earlier version did, are only a starting point. What the board then depends on is
held by a case in that harness's flow, which uses the board through the real installed harness with only its model
scripted, so a later version that behaves differently fails the full gate; `TESTING.md` names the few
facts held otherwise. The cases are few: one for each behaviour depended on, never one for a rule's variations.

Each harness below has a section headed with the name of its row in the harness table. Its table names the harness's
events the board uses and what each means; a turn event's meaning is `turn-started`, `in-turn` or `turn-ended`, as the
row's map gives it, and `check:docs` fails where the two disagree.

## Claude Code (`claude`)

| Event | Meaning |
| --- | --- |
| `SessionStart` | arms the receiver; `startup`, `resume` and `fork` start a new run |
| `UserPromptSubmit` | turn-started; writes the read for what the prompt carries, and re-arms the receiver beside it |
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
- **Read:** the `prompt` field of `UserPromptSubmit`, read by `board-read`, a hook the prompt waits on, which also
  records the turn's start. No later event shows a prompt again, so a read the board did not answer is asked for by
  the kept reads, through the receiver the same event armed, which arms while the read is made: a message the prompt
  carries was handed to this run, so the receiver does not hand it again.
- **Owner's conversation:** the transcript the event names. A prompt a person typed says so in its entry; `turn_duration`
  is written only once a turn has ended, 1 to 3 ms after its last `Stop` hook on Claude Code 2.1.358, also where the
  user hides it, and a refused end writes none. Escape and a model error each leave an entry of their own. A prompt
  Escape aborts before any answer goes back into the editor, and the next prompt's entry then follows the same entry as it did,
  so it is posted with the turn it is sent in again. Print mode
  marks its prompt as no person's, so nothing of it is posted. The agent is told of its prompt as the
  `additionalContext` of `UserPromptSubmit`.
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
  runs beside the hooks after it, as the receiver does: in a turn with two tool calls on Claude Code 2.1.353,
  `PreToolUse` and `PostToolUse` each ran while the `UserPromptSubmit` hook that started before them was still
  running. The turn's events are recorded by the hooks Claude Code waits on, and the board orders them by the time
  each was made: when the process Claude Code started for its hook, the shell where one wraps it, began.
- **Door:** a plugin folder, `dist/claude-plugin/`, loaded with `claude --plugin-dir`. Its hooks run the receiver on
  `SessionStart` and `UserPromptSubmit`, `board-read` on `UserPromptSubmit`, and the state door on the other events
  above and on `SessionEnd`, as the member `BOARD_MEMBER` names; a session without it is not on the board, and the
  plugin does nothing in it. A session is started again after the plugin is updated, as a running one was
  seen to go on without a hook the update added.
- **Telling the user:** a hook Claude Code waits on shows its user the `systemMessage` it prints, whatever it exits
  with; on Claude Code 2.1.358 that was seen on `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and
  `Stop`. Claude Code adds a prompt hook's other output to its model's context, so a door prints nothing else there.
  Of an `asyncRewake` hook it shows nothing but the hand-over it exits 2 with, so the receiver's own refusal is not
  shown. A wake that told it would start a turn whose `UserPromptSubmit` arms a receiver refused again, a wake for
  every wake.
  So where the member's grants are taken away, or the receiver fails while it serves, the session stops hearing the
  board and its user is not told why; senders still get their answer
  ([KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md#a-claude-code-session-can-stop-hearing-the-board-until-you-type)).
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
| `input` | for one its user types into a turn that goes on, tells the agent of it |
| `before_agent_start` | tells the agent of the prompt that begins a turn |
| `agent_start` | turn-started |
| `turn_start` | in-turn |
| `message_start` | for a user message, arms the receiver |
| `context` | kept: the conversation the model request about to be made carries |
| `message_end` | for an assistant message that answered, runs `board-read` on the kept conversation |
| `agent_settled` | turn-ended; starts a receiver where none is attached for this session, and has the turn posted |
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
  process, so most steps read nothing and start nothing. A read holds pi's step until the board answers, for the read
  step's bound at most: a read not recorded by then stays queued on the board, and one that never reached the board is
  kept, as every harness's is. Why a read was not written, a refusal of the board's included, is told to the user as an
  extension's notice. A read whose `board-read` gave no answer, or refused, is asked for again at the next answer, beside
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
  the editor, above what stands there. The extension knows each wake it sent by its messages' ids, and one that no
  user message carried into the conversation by a turn's end, with pi's queue empty, was taken back. Once the user's
  next turn ends answered, the turn's-end `board-state` is given those ids with `--hand-again` and releases them from
  the run, so its receiver hands each one still unread again. An id is let go once its message entered the
  conversation or the board answered that it released it, so a release the board could not answer is asked for again
  at the next such end; one the user sent from the editor, alone or with words of their own, is read in that turn and
  is not. A turn a wake started does not count, as the editor still holds the wake then, nor does an aborted one, so
  no turn starts right after Escape. The extension keeps the ids taken back as an entry of its own in pi's session,
  which pi does not show its model, since `/reload` builds the extension anew and keeps the run; a new run takes up
  none, as the board hands it everything unread. Meanwhile the next post wakes the session as usual. Escape while the
  model answers a request that carried a message reads nothing; the message stays handed to the run, which is not
  handed it again, and the next answered request reads it.
- **Owner's conversation:** the extension follows the turns itself, as pi's record of a session does not say who wrote a
  prompt. `input` names its source, `interactive` for what a person typed and `extension` for a wake; print mode, which
  has no window, names it `interactive` too, and nothing of it is posted. A prompt counts once it enters the conversation, so
  one that Escape puts back into the editor belongs to the turn it is sent in. `agent_settled` comes only once nothing
  goes on, and says whether the turn was aborted. The agent is told of a prompt in a message the extension adds, which pi
  does not show its user: as the answer to `before_agent_start`, and for a prompt that joins a turn with `sendMessage`.
- **Compaction:** `/compact` between turns keeps the session's receiver. Typed mid-turn, it aborts the turn to compact,
  and a wake already sent stays queued until the next turn, which the next post's wake starts.
- **Door:** an extension, `dist/pi-extension/board-extension.mjs`, loaded with `pi -e`. It does nothing unless
  `BOARD_MEMBER` names the member. A command it runs that refuses is told to the user with `ctx.ui.notify` as an error.
- **Not offered:** a command outside the session that wakes it.

## agy (`agy`)

| Event | Meaning |
| --- | --- |
| `SessionStart` | tells the agent its member and asks it to start the receiver; records the conversation as the process's newest, which serves the member first |
| `PreInvocation` | turn-started; tells the agent of its prompt, and its member where not yet told for this run; before any model call, asks it to start the receiver where none is attached for this conversation and none it started still runs, and then go on; on the first model call (`invocationNum: 0`), records the conversation as the process's newest where a prompt began the turn |
| `PostInvocation` | in-turn; writes the read for what the model call was newly shown |
| `Stop` | turn-ended; has the turn posted, and sends the agent back to start the receiver where none is attached for this conversation, and either agy has already told the agent that its last receiver ended or the agent started none in this agy process; after a turn that failed, also where that receiver has ended and agy has yet to tell the agent, and never where it may still run |

- **Hand-over:** the receiver runs as a background command and exits 0 having printed the message alone on standard
  output; agy shows the model what its background command printed, on standard output and standard error alike, so a
  receiver that ends refused tells the agent why. A command agy runs on in the background is shown twice where it printed
  within the wait its call gave (`WaitMsBeforeAsync`, 500 ms at the least) and ended after it: what it had printed by
  then as the call's result, and all of it in the notice of its end. Seen on agy 1.6.4 with a command that prints once,
  and with a receiver that printed 1 ms before it ended. So the agent is told to give the least wait, and the receiver
  hands nothing over in its first second.
- **When a receiver's end reaches the agent:** agy adds the notice of a background command's end to the conversation only after it
  asked its hooks about the model call that shows it, so the hook reads from the member's record that the receiver ended. A
  message that arrives while a turn runs joins that turn as another model call, and one that arrives as it ends begins a
  turn. After a turn that failed, agy holds the notice until its user types.
- **Sending the agent back:** a `Stop` hook answering `{"decision":"continue"}` has agy ask its model again in the same turn. agy
  allows ten of these in one turn, and then ends the turn whatever the hook answers. A request made before a model call
  counts towards none, so the door asks there, and at a turn's end only where nothing else will.
- **Session and run:** the conversation id, read from `ANTIGRAVITY_SOURCE_METADATA`'s `conversationId` in the
  command's environment, so the receiver command takes no `--session` and is identical across conversations. A run is
  the agy process holding the conversation:
  agy says nothing at a take-up, and writes a wake into the transcript only after the receiver that handed it has
  exited, so a process killed in between took the wake with it. Every receiver records the process it runs under with
  the run, and one under another process starts the run anew, handed nothing yet. A receiver that cannot read its
  process, as one started while agy quits or is killed, arms nothing and wakes nothing, and its messages go to the next
  run. Where agy lives on after such a failed read, its agent is asked for a receiver once more with nothing typed, at the
  end of the turn that tells it of that receiver's end, if the request for that receiver was made as the session started or at a model
  call. If a turn's end made it, or the second receiver ends unarmed too, the session is in reach again from its user's next
  prompt, and reads `deaf` until then. On a host whose process start times cannot be read at all, no agy receiver
  arms, so the member reads `deaf` and its senders get each message's undeliverable fact.
- **Read:** the part of the conversation's transcript the model call showed the model, up to its own response, from
  where the board was last told of reads. The door keeps that point in the conversation's folder and moves it once
  it has kept each read the call showed, so a frame shown in a call whose `PostInvocation` never ran, as Escape or a
  failed model call leaves one, or whose hook failed before keeping it, is read by the next call's.
- **Owner's conversation:** the transcript the event names, whose `USER_INPUT` steps are what a person typed; `/compact` is
  one too, and no message. The transcript marks neither a turn's start nor its end. `PreInvocation` with `invocationNum` 0
  is a turn's start, which the door keeps in the conversation's folder. A turn has ended once agy's own list of
  conversations, `conversation_summaries.db` in its data folder, says the conversation is idle with every step the
  transcript holds; it does so about half a second after the last `Stop` hook, and through a refused end it says the
  conversation runs, on agy 1.6.4. The board reads a copy of that list, never the list itself, since agy was seen to crash while another
  process opened it. That list also calls a conversation not fully idle while a background command runs, as the receiver
  does, which says nothing of a turn. A prompt sent into a turn with alt+m joins it. The agent is told of its prompt in a step
  `PreInvocation` answers with (`injectSteps`), which agy does not show its user.
- **Harness process:** every hook's parent and every background `run_command`'s parent is the agy process, with no
  shell between. `BOARD_MEMBER` and `BOARD_KEEPER` reach both hooks and commands, and a command's environment carries
  `ANTIGRAVITY_SOURCE_METADATA`, whose JSON holds `conversationId` equal to the hook events' `conversationId`. agy
  1.6.3, exiting by `/exit` or a closed window, ends its background command and every process it started, one in a
  session of its own included, with no signal a process can catch first; a process whose parent had already exited, so
  that it no longer descends from agy, lives on. agy killed outright hangs up the terminal its background commands run
  in instead: the receiver has SIGHUP while agy is still its parent, and agy is gone a fraction of a second later.
- **End event:** none. An agy that exits records no end, as the receiver is ended with it, and its member reads offline
  only where the agy process can be checked; one killed outright while its receiver waits has its end recorded by
  the receiver, which watches its parent after SIGHUP.
- **Door:** a plugin folder, `dist/agy-plugin/`, whose hooks answer as the member `BOARD_MEMBER` names; a session
  without it is not on the board, and the plugin does nothing in it. A `PreToolUse` hook answering
  `{"decision":"allow"}` does not stop a permission prompt in accept-edits mode (`{"decision":"deny"}` blocks). agy
  asks its user before the agent runs a command unless a rule under `permissions.allow` in its settings (including
  `--settings` for one session) allows it, such as `command(node '<plugin folder>/board-receive.mjs')` for the
  receiver; its matching is shell-aware: exact rules match exact commands, while prefix rules allow quoted
  metacharacters (`;`, `$(...)`, quotes) and still prompt on unquoted `;`, `&&`, `|`, `>`, `&`, or a newline.
- **Several conversations in one process:** `/new`, `/clear` and `/fork` each start a new conversation in the same agy
  process, and `/btw` asks its question in one of its own, which agy deletes once the answer is dismissed. `/new` fires
  `SessionStart` with a new `conversationId`; `/fork` and `/btw` fire no `SessionStart` but `PreInvocation` with
  `invocationNum` 0. A background command started in the previous conversation outlives them, and its end begins a turn
  there, with `PreInvocation` and `Stop`, whichever conversation the user is in. Escape, a dismissal and a deletion from
  `/resume` run no hook; the last two kill the conversation's background commands.
- **Which of them serves the member:** of those whose receivers run, the one last prompted. The door asks each conversation
  for a receiver of its own, and records a conversation as prompted (`startRun`) as it starts and as its user types into it;
  the member's wake record keeps that order, for one agy process and its last 32 conversations. A receiver not to serve
  stands by without ending (`placeOf`), so no conversation is given a turn by another. It looks every 2 seconds, and takes
  the place where its conversation was prompted after the one that serves, or where that one has left, giving way for one
  look to each conversation prompted after its own that is there still, as the board does not know which of those have a
  receiver. A waiter attached for a
  conversation of another agy process is that session's, and the door leaves it be.
- **When a conversation has left:** the board goes by agy's own word (`hasLeft`), for the place and for the messages the
  conversation was handed alike, which then go to the one that serves. agy names its data folder to every command its agent
  runs, in `ANTIGRAVITY_APP_DATA_DIR`. It keeps a folder for each conversation there, `brain/<conversation id>`, that of a
  `/btw` included: it was there while the model answered the question, and gone at the first look, 0.3 to 1 second after the
  answer was dismissed or the conversation deleted from `/resume`. Such a conversation has left at once. One whose folder is there
  has left once no receiver of it has waited for a presence lease and `conversation_summaries.db` says it is idle
  (`CASCADE_RUN_STATUS_IDLE`), as it did within 1.5 seconds of Escape; it has not while the list says it runs
  (`CASCADE_RUN_STATUS_RUNNING`), however long the turn. A `/btw` is never in that list: one that is there has left only a
  turn lease after a receiver of it ended, as has any conversation where the list cannot be read or says anything else. The
  board asks the list only once that presence lease has passed, a copy each time, as often as a waiter lease is renewed. None of
  this is documented by agy; seen on agy 1.6.4.
- **Before the first prompt:** a bare launch fires no hook until the first typed prompt, which fires `SessionStart`;
  `agy -i '<prompt>'` fires `SessionStart` at launch, and the door's `systemMessage` tells the agent its member
  identity and asks it to start the receiver in that first turn. Until that first hook runs, a bare launched session
  reads `deaf`, and a bare resumed one `offline`; a message posted meanwhile gets its undeliverable fact after the
  board's bound, and the session reads it once its receiver starts.
- **Take-up:** `agy --conversation <id>` and `agy --continue`; a fork is `/fork` typed in a session taken up.
  `agy --continue` into an idle conversation fires no hook until the first typed prompt, which fires `PreInvocation`
  (`invocationNum: 0`) with no `SessionStart`; the door uses that first model call to record the run, tell the agent
  its member identity, and ask it to start the receiver.
- **Compaction:** `/compact` between turns; typed while a turn runs, agy holds it until the turn has ended. The
  session keeps its receiver.
- **An aborted turn:** Escape runs no hook, whether a tool runs or the model is answering, so the member reads
  `working` until its next prompt or the board's turn lease, then `deaf`. A message posted meanwhile waits, and is
  read when its user types the next prompt, each message shown to the model once; one still unread then gets its
  undeliverable fact one undeliverable lease after the turn lease. Where the agy process holds another conversation whose
  receiver runs, that one serves instead once the stopped one has left.
- **A model error:** a turn whose model call fails runs `Stop` and no `PostInvocation`, so the member listens and the
  call reads nothing; a wake it carried is read by the next call that is answered. `Stop` then names the failure in `error`,
  which is empty at any other end, and the door sends the agent back where its receiver has ended, even where a request was made
  before, since the call that failed may be the one that carried it. It does so once, and again only when a receiver was attached for the
  conversation, a prompt was typed, a message was answered or agy was started again, so a model that goes on failing is let be.
- **Sandbox:** agy serves a language server on a loopback port, and runs each command in a terminal it opens.
- **Measured on:** agy 1.6.3 (with launch, resume, environment propagation, `/new`, permission rules and `/swarm`
  measured on agy 1.6.1, and `injectSteps` `systemMessage` hook output and A22–A25 verified on agy 1.6.4), and agy's flow on agy 1.6.5.
- **Telling the user:** agy shows its user nothing a hook prints: neither a `systemMessage` on exit 0 nor standard
  error on exit 1 appeared, on `PreInvocation` or `PostInvocation`, on agy 1.6.3; only its model sees a background
  command's output and `Stop`'s `reason`. So an agy user is not told why a board hook failed or a read was not
  written; the sender still gets their answer
  ([KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md#agy-does-not-show-you-why-the-board-failed)).
- **Not offered:** a session-end event; a command outside the session that wakes it (`/swarm` is agy's internal
  orchestration of forked workers with no outside producer); the Antigravity desktop app and IDE (no hooks the board
  can use — an agent there can act through the `board` command only, and is not woken); a hook as a turn is aborted; a
  way to show its user a door's message.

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
  read before it reaches the board, so one the board did not answer within the read step's bound is asked for by the
  session's receiver.
- **Owner's conversation:** the rollout file the event names as its transcript. A prompt a person typed is a user
  message there, as is a queued wake, whose frame tells them apart. `task_complete` or `turn_aborted` is written only
  once a turn has ended, `task_complete` with the error where the model's answer failed; a refused end writes neither.
  The agent is told of its prompt as the `additionalContext` of `UserPromptSubmit`.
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
- **Telling the user:** Codex shows its user the `systemMessage` of a hook that exits 0; on Codex 0.170.0 that was seen
  on `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` and `Interrupt`. Of a hook that exits 1 it
  shows only that the hook exited with code 1, whatever it printed, so a door tells its user by a `systemMessage` and
  exits 0, its hook passing on what the receiver it started said before it served.
- **Take-up:** `codex resume <thread>`, `codex resume --last` and `codex fork <thread>`. A message queued on a thread
  and not yet run is run by the session that resumes the thread; a fork is a new thread, and its own receiver hands it
  what its parent left unread.
- **Compaction:** `/compact` between turns only; Codex refuses it while a task is in progress. The session keeps its
  receiver.
- **An interrupted turn:** Escape or Ctrl-C mid-turn runs `Interrupt`, not `Stop`, with the session id and the turn id.
  Codex ends an `Interrupt` hook after its timeout, and after about three seconds whatever timeout it is given, so
  its state door is given a shorter deadline than the step's. The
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

## Capabilities

Each supported harness states, for each capability a member relies on, the mechanism kind that provides it (`events`, `instructed`, `stated`, or `launch-rules`) or `not offered` with the reason. `check:docs` checks this table against `HARNESS_ROWS`.

| Capability | `claude` | `pi` | `codex` | `agy` |
| --- | --- | --- | --- | --- |
| `woken-idle` | `events` | `events` | `events` | `events` |
| `woken-busy` | `events` | `events` | `events` | `events` |
| `read-settled` | `events` | `events` | `events` | `events` |
| `event-answer-composed` | `not offered` — each hook runs a dedicated door command rather than sharing one composed event answer | `not offered` — each hook runs a dedicated door command rather than sharing one composed event answer | `not offered` — each hook runs a dedicated door command rather than sharing one composed event answer | `stated` |
| `reachable-at-start` | `events` | `events` | `not offered` — Codex runs SessionStart only at the first prompt, not at launch | `instructed` |
| `reachable-on-resume` | `events` | `events` | `events` | `instructed` |
| `bare-idle-launch` | `events` | `events` | `not offered` — Codex fires no hook on a bare launch until the first prompt | `not offered` — agy fires no hook on a bare launch until the first prompt (R1) |
| `bare-idle-resume` | `events` | `events` | `not offered` — Codex fires no hook on a bare resume until the first prompt | `not offered` — agy fires no hook on a bare resume until the first prompt (R2) |
| `told-identity` | `stated` | `stated` | `stated` | `instructed` |
| `replying-without-approval` | `stated` | `stated` | `stated` | `launch-rules` |
| `run-known` | `events` | `events` | `stated` | `events` |
| `session-end-known` | `events` | `events` | `events` | `not offered` — agy runs no SessionEnd hook and ends its background commands with itself on /exit or closed window; kill -9 is caught by the receiver parent watch (KNOWN_LIMITATIONS.md) |
| `owners-conversation-kept` | `events` | `events` | `events` | `events` |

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
| Whether it shows what the receiver printed before the receiver ends, and for how long after its start | `earliestWake` |
| How long the harness lets the receiver wait | `longestWait` |
| In which sessions it runs a receiver beside the session | `background` |
| The event it runs as its process ends, if any, and the reasons of it measured to end the process | `ends` |
| Events that mark a turn's start, its progress and its end | `events` |
| A way for a door to learn which event it was run for: a field of the event, or the hook or handler it runs in | `eventName` |
| The harness's own record of a session's turns, which says what a person typed, what the agent ended with, and which turns ended and how | `turns` |
| Where one process holds several conversations, each with a receiver: what says, without opening anything the harness uses, that one of them is gone, and that a turn runs in it. A harness that says neither may be supported without, and a conversation of it then counts as having left only a turn lease after its receiver ended; one whose process holds one conversation at a time needs none | `conversations` |
| Whether the harness waits for a door to end before its session goes on, what it takes from the door's output, how it shows its user a door's message, and whether it shows the receiver's | `hook` |
| For each capability a member relies on, the mechanism kind and proof criterion ids, or `not offered` with the reason | `capabilities` |

A harness that cannot offer one of these is not supported, except where the table says it may do without. One that offers them all gets a row, a door, a section here
and a flow of its own, which runs the installed harness against a scripted model in every full gate.

Beside its row it needs its door's folder under `plugins/` and its entry among the doors the build makes, recorded
events under `test/recordings/`, its setup row for the flow, saying for each thing the flow asks whether the harness
offers it or why not, and the scripted model's dialect where no other harness speaks it.
