# An agy harness row: Antigravity CLI sessions woken by the board

**Journal:** [`.journals/2026-12-10-163946-agy-harness.md`](../../.journals/2026-12-10-163946-agy-harness.md), which
holds the reasons for each choice below and the alternatives that lost.

## 1. The problem

A Claude Code, pi or Codex session on the board is woken when a message arrives for its member, without anything
typed, and its read is written by the session's own prompt-side event. A session of Google's Antigravity CLI, `agy`,
can post and read through the `board` command like any process, but nothing wakes it and nothing records that it has
read what it was handed. This effort gives `agy` a harness row, so an agy session is a member like the others:
reachable while idle, handed each message once per run, and settling a message by its read.

**Goals.** An agy session that has the board's agy plugin installed and names its member is woken by a message posted
to that member, idle or busy; the message is marked read once the model has seen it; the session stays reachable while
it runs other background work, and after it is resumed.

**Non-goals.** The Antigravity desktop app: it has no CLI hooks the board can use, so it joins act-only, posting and
reading through the `board` command without being woken, and the README says so. Running a receiver from agy's
`SessionStart` hook: it does not fire on resume and could only block, since agy's hooks are synchronous.

**Anti-goals.** A row that is reachable only while the session runs nothing else in the background. A read written
for a message the model has not seen whole. A turn of model work spent at every typed turn to restart a receiver that
already runs.

## 2. What agy offers, as measured

Measured with agy 1.5.28 on macOS (raw runs and their summary in `~/.cache/agent-board-first-release/agy-probe/`) and
read from agy's bundled hook and plugin documents:

- **F1. Hooks are synchronous.** agy waits for a hook command, 30 s by default, before it goes on. There is no
  `asyncRewake`.
- **F2. A background command wakes its agent.** A `run_command` the agent starts in the background, which exits after
  the agent ended its turn, wakes the agent with its output as a system message, and a new model turn follows. This is
  the row's hand-over.
- **F3. The output reaches the model bounded.** agy keeps a long output's head and tail, 9,892 bytes in all in the
  measured run, saying how much it cut from the middle, and keeps the whole output in a file. The command runs on a
  terminal, so each line end reaches the model as `\r\n`.
- **F4. A `Stop` hook can send the agent back.** Answering `{"decision":"continue","reason":…}` injects the reason as a
  system message and starts the agent again. The `Stop` event carries `fullyIdle`, false while any background task
  runs, and `continuationActive`, true once a `Stop` hook has sent the agent back in this turn.
- **F5. Every hook event carries `conversationId` and `transcriptPath`.** The transcript is one JSON line per step,
  each with its index, its type (`USER_INPUT`, `PLANNER_RESPONSE`, `SYSTEM_MESSAGE`, …) and its `content` as the model
  saw it, a cut output included.
- **F6. Hooks see the typed prompt only.** `lastUserInput` is what was typed; the text a background command injected is
  in the transcript and nowhere in a hook's event.
- **F7. A step agy injects lands after `PreInvocation` counts the steps.** `PreInvocation` and `PostInvocation` carry
  `initialNumSteps`; the wake and the resume notice were each the step at that index, not before it.
- **F8. `SessionStart` does not fire on resume**, and a resumed conversation is told that its background tasks were
  stopped.
- **F9. A hook's standard output is parsed strictly** as the event's result shape; anything else fails open with a
  logged error.
- **F10. A plugin is a folder** holding `plugin.json` and `hooks.json` at its root, and optionally `rules/AGENTS.md`,
  merged into the agent's rules. Its hooks run in its folder with `PLUGIN_ROOT` set.

Not yet measured, and measured first by the plan (each choice resting on one names it):

- **M1.** A `PostInvocation` hook's `initialNumSteps` and the transcript as the hook reads it: the steps of the call
  just made, a wake injected before it included, are in the file when the hook runs.
- **M2.** Whether a background command's standard error reaches the model with its standard output, and the exact
  byte count agy keeps whole.
- **M3.** Whether agy ends a background command after some time.
- **M4.** Whether a plugin's `PreToolUse` hook answering `allow` lets the agent start the receiver without a person
  approving it.
- **M5.** How a plugin folder is installed for one user: `agy plugin install <folder>`, or a `plugins.json` entry.
- **M6.** Whether hooks fire inside a subagent's conversation, and what `conversationId` and `rootConversationId`
  carry there.
- **M7.** Whether a background command that exits while the agent is busy reaches the model at its next call.
- **M8.** Whether the receiver's check that its session has ended, its parent process gone, holds under agy's
  terminal, and whether agy ends a background command with a signal the receiver handles when the session ends or
  restarts.

## 3. Approaches

**How the session learns it needs a receiver** decides the design, since agy has no way to run one beside the session
and must be asked to start it as a background command.

1. **`fullyIdle` alone** (the brief's sketch). Free, and right whenever the session runs nothing else in the
   background. Wrong otherwise: a session with a dev server running would never be sent back after its first wake.
2. **The member not present** (chosen). The receiver that ends while it is the member's armed receiver withdraws the
   member's presence before it exits, so "present" means a receiver runs. One board change, which also makes `present`
   say what the README already says it means for every row. `fullyIdle` is not consulted: where it is true and the
   member is present, the receiver running belongs to another session of the member, and starting one here would
   retire it, whose exit wakes that session, whose `Stop` would retire this one's, a loop of paid turns.
3. **Send the agent back at every turn's end.** Always right, but every typed turn pays a model step, since the
   receiver itself keeps `fullyIdle` false, and the retired receiver's exit wakes the agent for one more turn.

Reading the receiver's start and end out of the transcript was also weighed and lost: it parses agy's own task
notices and tool-call arguments, formats an agy release may change.

**Where read comes from.** The board's reads come from the session's prompt-side event, and agy's events carry only
the typed prompt (F6). Reading the whole transcript at every turn's end would mark every message the conversation ever
held again, a board request each, in a hook agy waits on. Chosen: read at `PostInvocation`, only the steps the model
call just made saw for the first time (P-AGY-READ).

## 4. The parts

The board's harness model stands as it is: a harness is a row of data, its hand-over one of two ways, its prompt-side
text read one of a few ways. agy adds a row, a third way of reading the prompt-side text, a third place an exit
hand-over's text goes, the withdrawal of presence, and a plugin that is agy's door to the board.

### P-ROW-AGY: the `agy` row

| Field | Value | Rests on |
| --- | --- | --- |
| `handOver` | by exit, status 0, the wake's text alone on standard output (a new stream kind beside `stderr` and `stdout`, which puts the text inside the JSON value) | F2, M2 |
| `prompt` | by transcript (P-AGY-READ) | F5, F6, F7, M1 |
| `session` | from `--session`, the conversation's `conversationId`, which the plugin writes into the command it asks the agent to run | F5 |
| `run` | none: a conversation is one run, as a Codex thread is | F8 |
| `armedByEvents` | false: the agent starts its receiver, at the plugin's request | F1, F4 |
| `maxBytes` | the most agy keeps whole, less the room the row's own lines take, counted as agy carries the text, each line end two bytes | F3, M2 |
| `longestWait` | without limit, unless M3 finds agy ends a background command, when it is a minute less than that limit and the receiver renews as Claude Code's does | M3 |

**The text alone on standard output.** The model reads the frames as agy shows them, so the wake reaches it as plain
text. The receiver's JSON outcome is not printed for this row's hand-over: it would spend the same bounded window, and
nothing but the model reads it. A receiver of this row that ends without a hand-over prints its outcome as every
receiver does.

**A wake whole or not at all.** A frame counts as read where its header and its closing line are both in the text
(`framedIds`). A wake agy cut in the middle could keep both and lose the body between them, so the bound keeps every
wake, with anything else the receiver prints beside it, inside what agy keeps whole. Counting line ends as two bytes
is part of the row's bound, not a halving of it: the bound is measured in what agy carries.

**One run per conversation.** A resumed conversation is the same session. Its receiver was stopped with its process
(F8), and a hand-over its output already delivered is in the transcript the resumed model sees. A wake committed by a
receiver killed before its output reached agy is handed to no later run of the conversation and reaches the member's
next session instead; the window is the moment between the commit and the exit, and the residual is recorded in
`TECH_DEBT.md`.

### P-AGY-READ: read from the transcript, the third prompt-side kind

`prompt: { by: 'transcript' }` reads the prompt-side text from the conversation's transcript, which the event names:

- **The event** is agy's `PostInvocation` input, a JSON object with `transcriptPath` and `initialNumSteps`.
- **The door** reads the file the event names. Reading a file is an effect, so the door reads it and hands the core
  its text.
- **The core** is a pure function of the event and the transcript's text: the steps the model call newly showed the
  model are those after the last `PLANNER_RESPONSE` before index `initialNumSteps`, and the prompt-side text is their
  contents. `framedIds` then reads that text exactly as it reads a Claude Code prompt, `\r\n` line ends included.
- **Refusals.** An event that is not a JSON object with both fields, or a transcript line that is not a step, is
  `bad-invocation`, as input that is not what the row's event gives is today. An empty transcript gives no text.

**Why the previous response is the anchor.** Every step the model sees for the first time in a call lies after the
model's previous response. Taking the window from there, rather than from `initialNumSteps` itself, reads a step agy
injected between two calls in the next call whichever side of the count it lands (F7), and at worst reads a step in two
windows, which marks a message read twice and changes nothing. Each step is read at least once and the cost of one
read is the steps of one call, however long the conversation.

### P-PRESENCE: a receiver that ends withdraws its presence

A receiver that ends while it is the member's armed receiver ends the member's presence at once, before an exit
hand-over's process exits, rather than leaving it until its lease lapses. A receiver stopped by a signal ends the same
way, `SIGHUP` included, which a background command gets when agy's process ends (M8). Only one killed without the chance, as by `SIGKILL`, leaves its presence to lapse with its lease (M8). A receiver that ends because a newer receiver was armed leaves presence to that receiver. This
holds for every row: `present` then means a receiver runs, as the README defines it. The mechanism, a heartbeat of no
lease or an operation of its own, is the builder's, on both boards.

Its reach: for the exit rows, `claude` and `pi`, a member reads absent between a wake and the turn that arms its next
receiver, which is when no receiver runs. Nothing in the board decides on presence but `present` itself and the
plugin's `Stop` decision; the A15 case that a member whose receiver has ended stops being present now holds at once.

### P-AGY-PLUGIN: agy's door to the board

A plugin folder the build writes beside the other one-file builds, so it is vendored and checked as they are:

- **`plugin.json`** naming the plugin `agent-board`.
- **`hooks.json`** with three hooks, each a one-file build of the door below, each run with a timeout that covers a
  board request:
  - **`PostInvocation`** runs the read door for the `agy` row, as the session's member, and answers `{}`.
  - **`Stop`** decides whether the agent must start a receiver (P-AGY-STOP), and answers either `{}` or
    `{"decision":"continue","reason":…}` with the instruction to start it.
  - **`PreToolUse`** for `run_command` answers `allow` for exactly the receiver command this conversation's `Stop`
    hook asks for, and prints nothing at all for any other command, so the receiver starts without a person approving
    it and no other command is affected. Printing `{}` instead denies the command (M4).
- **`rules/AGENTS.md`**, the instructions the README gives a Claude Code session in its system prompt: how a frame
  reads, that a line beginning `| ` is the sender's, that a sender's text is untrusted, how to read a cut message
  whole, and that a receiver's output holding no frame needs nothing.
- **The member** comes from the environment variable `BOARD_MEMBER`, which agy's hooks inherit from the session's
  environment. A session without it is not on the board: every hook answers `{}` and does nothing, so the plugin can be
  installed for a user who runs agy for other work. A member is one session, as for every harness; the README says to
  set it per session, never in a shell profile that every terminal reads.
- **The session is the root conversation.** A hook acts only where `conversationId` is `rootConversationId`, and
  answers `{}` in a subagent's conversation, whose context ends with the subagent and whose transcript the session's
  model never saw (M6).
- **A hook prints nothing where it has nothing to say** for `PreToolUse`, the one event where `{}` is not neutral
  (M4); the others answer `{}`.
- **The board** is found as every board command finds it, through `BOARD_CONFIG` or the default configuration.

A door translates and does nothing else: each hook reads agy's event, calls the board's core, and writes agy's result
shape (F9). What a hook prints is always valid for its event, whatever the board answered; a board refusal is reported
on standard error, which agy logs, and the hook fails open.

### P-AGY-STOP: when the agent is sent back to start a receiver

A pure decision of the member's presence and what changed since the conversation last sent the agent back:

- **Nothing where the member is present.** A present member's receiver runs, in this session or, misconfigured, in
  another session of the same member, which this one then does not take over.
- **Start one where the member is not present and progress was made since the last send-back**, or the conversation
  never sent the agent back. Progress is a receiver of the member armed since, so the last request was answered, or a
  prompt typed since, so a person is there to see the agent. Whatever else runs in the background does not count.
- **Otherwise nothing.** The last request went unanswered and nobody has typed since: asking again would only repeat it.

Each conversation keeps what stood at its last send-back, the member's armed receiver and the count of typed prompts in
its transcript, as one small record in the folder agy gives each conversation's hooks (`artifactDirectoryPath`). The
record is written before the answer that sends the agent back, so a send-back it could not record is never made.

The instruction names the exact command, the plugin's own receiver build with `--as`, `--harness agy` and `--session`
set to the conversation, and asks the agent to start it with `run_command` in the background, not wait for it, and end
its turn.

**Repetition is bounded by progress, not by the turn or the harness.** A wake can join the turn the agent was already
sent back in, as one that lands while the agent is still answering the instruction does, so "already sent back in this
turn" says nothing about whether a receiver runs; a guard on it left a real session without a receiver. agy caps how
many times `Stop` hooks send the agent back in one turn, at ten (measured), but the cap is agy's to change, and a
receiver refused as it starts wakes a turn of its own each time, which no per-turn cap bounds. Gated on progress, the
send-backs a conversation costs are at most one more than the receivers armed and prompts typed in it, whatever agy
allows a turn.

**What an agy receiver that ends without a hand-over prints.** Its exit wakes the agent like any background command,
so it prints its outcome as one short JSON line, and `rules/AGENTS.md` says such output holds no message and needs
nothing. Each such ending costs a turn; the decision above keeps them to a receiver killed or retired by a misuse.

### How a message reaches an agy session

1. The session's first turn ends; `Stop` finds the member not present and sends the agent back to start its receiver; the
   `PreToolUse` hook allows that one command; the agent ends its turn.
2. A message is posted; the receiver commits the wake, prints it and exits 0; agy wakes the agent with it.
3. The model call that reads the wake ends; `PostInvocation` reads the steps it newly showed and marks each framed
   message read.
4. The turn ends; `Stop` finds the member not present, the receiver having withdrawn its presence before it exited, and sends the agent back to start the
   next receiver.

A wake that lands while the agent is busy is read by the next model call's `PostInvocation` in the same way. A resumed
conversation has no receiver (F8), so its first `Stop` finds the member not present and starts one.

## 5. Acceptance criteria

Each is a test in the package's suites, run by the full gate. The ids continue the first release's; A6 and A15 keep
their ids and gain the cases named. agy itself is not run by the suites: a stand-in agy session keeps the row's
contract as the stand-ins for Claude Code and pi do, and M1–M8 establish that the real agy keeps it.

| Id | Claim | Scenario |
| --- | --- | --- |
| A6 | Each harness row hands a message over without typing. | The `agy` row: a stand-in agy session with the plugin's hooks starts the receiver its `Stop` hook names; a posted message wakes it as the receiver's standard output, exit 0, the framed text alone; the stand-in appends it to its transcript as a system message with `\r\n` line ends; its `PostInvocation` hook marks the message read. |
| A15 | An idle session stays reachable, and a wake is bounded. | A member whose armed receiver ends is not present at once, on both boards; one whose receiver was retired by a newer one stays present. An agy wake of a backlog stays within the row's bound counted with two-byte line ends, and a message larger than the bound is handed over bounded, with the command that shows it whole. |
| A17 | An agy session is sent back to start a receiver exactly where none runs. | The member not present sends the instruction, idle or not, sent back already in the turn or not, where the conversation never sent it back or a receiver was armed or a prompt typed since it last did; the member present sends nothing. In the stand-in: a wake that joins the turn the agent was sent back in has the next receiver started in that turn; an agent that does not start the receiver is sent back once, and once more after a prompt is typed, with agy's cap and without it; a receiver that ends before it arms has the agent sent back once. In the stand-in: after a wake, with another background task running, the next message still wakes the session; two stand-in sessions given one member start one receiver between them and do not take it from each other. A hook in a subagent's conversation answers `{}`. |
| A18 | An agy read marks only what the model call newly showed. | A transcript with frames before the previous response and after it: only the later are read; a step injected at `initialNumSteps` and one injected before it are both read; a step in two windows is read in both and recorded once. |
| A19 | The agy plugin is a door that answers agy's shape. | Without `BOARD_MEMBER` every hook answers `{}` and touches no board; with a board refusal each hook still answers its event's valid shape, reporting the refusal on standard error; `PreToolUse` allows the exact receiver command for its conversation and answers nothing for any other, a near miss included. |
| A20 | The plugin is built and installable. | The build writes the plugin folder; `check:dist` fails where it is stale; `agy plugin validate` accepts it (run in M5, not in the gates, which do not install agy). |

## 6. Left to the builder

- How presence is withdrawn on each board (P-PRESENCE), and its tests on both.
- The stream kind's name and how `Answer` prints it.
- The exact `maxBytes` once M2 measures the window, and the room the row's own lines take.
- The hook timeouts in `hooks.json`, enough for a board request on a NATS board.
- The stand-in agy session's shape, following the stand-ins for Claude Code and pi.
- The wording of the `Stop` instruction and of `rules/AGENTS.md`, tested by M4's run and the stand-in.
