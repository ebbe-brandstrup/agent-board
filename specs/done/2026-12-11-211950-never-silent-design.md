# Never silent: every post ends read or could-not-deliver, in every harness

**Journal:** [`.journals/2026-12-11-211950-never-silent.md`](../../.journals/2026-12-11-211950-never-silent.md), which holds
the reasons for each choice below and the alternatives that lost.

## 1. The problem

A message is never lost, but a member's session can stop hearing the board while nothing says so. A wake its harness
holds back, a hook timeout shorter than the receiver's renewal, a stale receiver retiring a live one, a receiver that
outlives a crashed session, a hand-over that failed: in each, a message sits delivered and unread, and a sender, or a
person watching for a note they left, cannot tell a session about to read it from one that never will. Each of these is
accepted in `TECH_DEBT.md` on the ground that no message is lost. That ground stands; what is missing is the fact.

**The claim this effort makes true:** every post ends in one of two facts, read or could-not-deliver, and never in
neither, for a session mid-turn, idle, compacting, crashed or with its terminal closed, and one taken up again by
resume, continue or fork, in every harness the board supports: Claude Code, pi, agy and Codex.

**Goals.**

- Whether a post ends could-not-deliver is decided from what the board sees alone: whether a waiter is attached for
  the member, whether the harness process lives, whether the message was handed over, and whether it was read. No
  harness event is needed for it, so a broken or changed harness hook never leaves a post in silence.
- What a session is doing, working or idle, comes from its harness's hooks or extension, layered on top. It can only
  hold the decision back while it is fresh, never make it.
- A member's state, working, listening, deaf or offline, and since when, is one current record per member that the
  board's own processes and the harness's events overwrite. `board present` and a new read of the state answer from it.
- A could-not-deliver fact carries the member's state and since when at that moment, shown by `board facts`, kept in
  the lasting record and in the recorder's view.
- Every supported harness ships its door as a built artifact in `dist/`: Claude Code's hooks, pi's extension, agy's
  plugin, Codex's hooks. pi stops relying on an extension the integrator writes.
- A harness contract document says which events and hand-over mechanisms the board uses from each supported harness
  and how, and what a new harness must offer to reach parity.
- A lean flow against real sessions of each harness runs in every full gate, so a harness release that breaks what the
  board uses is found at the next ship.
- The repository's own agent instructions state the parity rule and point to the contract document.
- Every command and every answer explains itself, so an agent learns the board by using it (P-SELF-EXPLAINING).

**Non-goals.** Closing each `TECH_DEBT.md` deafness entry: each becomes visible as a fact, which is the claim, and each
entry is updated to say so. A history of a member's turns or presence. Retrying a failed hand-over within its run.
Rewriting `TESTING.md` or rebalancing the existing suites, which another effort does; this effort adds its own tests in
the shape that effort works toward, logic in pure cores with unit tests and one small real-harness flow per harness.

**Anti-goals.** A post that ends in neither fact, because a hook broke, a harness changed, or the forwarder that would
have written the fact stopped. A could-not-deliver fact for a session whose harness's layer works and says it is in a
turn. A supported harness whose guarantees rest on a stand-in alone. A state record that grows with use. A
real-harness flow that grows into a second copy of the unit tests.

## 2. The parity rule

**Every harness the board supports has the same guarantees, delivered by the same parts, and is exercised against a
real session of that harness in every full gate.** A harness is one row of data and one built door; the core has no branch
per harness. A mechanism a harness does not offer (a harness with no fork has no fork to test) is recorded in the
contract document as not offered, which is not a gap. A guarantee a harness cannot be brought to is met in this effort
or the harness is declared unsupported, its row and door removed and the README saying why. That no message ends in
silence holds without exception; any other gap stands only where the harness itself causes it, the owner has accepted it,
and `KNOWN_LIMITATIONS.md` tells the board's users. The rule is stated in a new `AGENTS.md` at the repository's root, with `CLAUDE.md` a symlink to it,
which points to the contract document and names no other project.

## 3. What the harnesses offer

Known from the code, its journals and the installed harnesses (Claude Code; pi 1.8.0; agy 1.5.29; Codex 0.170.0):

- **F1. Claude Code** has `SessionStart` (source `startup`, `resume`, `fork`, `compact`, `clear`), `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `Stop`, `PreCompact` and `SessionEnd` hooks; `asyncRewake` wakes a session idle or busy.
- **F2. pi** runs an extension inside its own process. Its events include `session_start` (reason `startup`, `reload`,
  `new`, `resume`, `fork`), `input`, `agent_start`, `agent_settled`, `turn_start`, `turn_end`, `session_compact` and
  `session_shutdown`, which fires on Ctrl+C, Ctrl+D, SIGHUP and SIGTERM. `sendUserMessage(text, { deliverAs:
  'followUp' })` delivers a message into the session, after the current run where one is running.
- **F3. agy** has `PreInvocation`, `PostInvocation`, `Stop`, `PreToolUse` and `SessionStart` hooks, all synchronous;
  `SessionStart` does not fire on resume and no session-end hook is known. Its receiver is a background command the
  agent starts at the plugin's request.
- **F4. Codex** names `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `Stop`, `PreToolUse`, `PostToolUse`,
  `PreCompact` and `PostCompact` hooks in its binary, has `resume` and `fork`, and `codex queue --thread <id> --message
  <text>` queues a message on a thread.
- **F5. A receiver sees its harness process end** when its parent process goes, for every row whose receiver is the
  harness's child.

Not yet measured, and measured first by the plan; each part resting on one names it. The results become the first
content of the contract document (P-CONTRACT).

- **M1. Claude Code:** which `SessionStart` source `claude --continue` and `claude --resume` give from the command line;
  whether `SessionEnd` fires on a closed terminal and on `kill -9`; whether the turn an `asyncRewake` wake starts, idle
  and busy, runs `UserPromptSubmit`.
- **M2. Codex:** how hooks are configured for one user or session; what each hook's input carries; whether
  `UserPromptSubmit` carries text `codex queue` queued; whether a queued message reaches an idle interactive session
  with nothing typed.
- **M3. agy:** the signal a background receiver gets on compaction, resume and a closed terminal; whether a fork
  exists.
- **M4. pi:** that an extension loaded from a file keeps a receiver as its child across a turn, compaction and
  `session_shutdown`, and which events fire on `--continue`, `--resume` and `--fork`.
- **M5. A second wake path (P-SECOND-WAKE):** whether, for each harness, a command naming the session from outside it
  can wake a session its receiver cannot reach.
- **M6. The harness process:** that the receiver's parent process is the harness for each row, and that a process
  identity (its id and start time) is readable on macOS and Linux by another process of the same user.

A measurement that contradicts a part stops the build and goes to the owner before any code rests on it.

## 4. Approaches

**What decides could-not-deliver** (the owner's ruling, see the journal).

1. **Chosen: a hybrid.** A baseline from what the board's own processes see decides the fact; the harness's events
   add whether a session is in a turn, which only holds the decision back while it is fresh. A harness release that
   breaks the layer costs, at worst, a working session shown as idle and, after the bound, a could-not-deliver that a
   later read follows. No work is interrupted or lost, and no post is left silent.
2. **The state from harness events, with a lease.** The first draft. Rejected: the decision then rests on each
   harness's hooks firing as measured, and a harness release that changed them could leave a member looking reachable
   with nothing behind it.
3. **The baseline alone.** Rejected: a long turn after a wake that left no receiver would read as unreachable in
   every harness every time, a could-not-deliver on a session doing its work.

**Who writes the fact.** The forwarder, the only writer of the lasting record, which already reads every member's
requests each pass. Rejected: a deadline per message from its post (a session in a long turn with a waiter is
reachable throughout), and deriving the fact when `facts` is asked (the roadmap wants it in the lasting record with
the state at that moment).

**How a harness reaches the board.** One built door per harness in `dist/`, the real-harness flows installing exactly
that door. Rejected: shipping pi's extension alone, which leaves Claude Code and Codex supported by a paragraph of the
README, the gap the parity rule names.

## 5. The parts

The board's shape stands: a pure core behind one port, two boards, a forwarder that alone appends to the lasting
record, receivers that settle nothing, and a harness as a row of data. This effort adds one member record with two
layers, one fact kind, one forwarder rule, one door per harness, a contract document and a real-harness flow each, and
replaces the heartbeat with the record's waiter lease.

### P-STATE: a member's state, one current record in two layers

One record per member, overwritten and never appended, written only by the member's own processes. Each field has one
kind of writer:

| Layer | Field | Written by | Meaning |
| --- | --- | --- | --- |
| baseline | `session` | the receiver as it arms | the session the record is about |
| baseline | `waiter`, `until`, `renewedAt` | the receiver: armed, each renewal, ended | the member's one receiver, kept once its lease ends, and when that lease lapses; an end leaves the waiter an end and no lease, so no reader's clock can take it for attached; a renewal attaches a lapsed lease again, and only an arming attaches an ended waiter again |
| baseline | `harness` | the receiver as it arms | the harness process: the receiver's parent, by host, process id and start time; the host is named by a hash of the machine's own id, since macOS changes a machine's name with the network |
| baseline | `ended` | the receiver, seeing its harness process go by its identity, or watching it for a bound after a signal to stop; or the board command a door runs on its harness's end event, for the harness process it runs in | when the harness process ended |
| layer | `turn`, `turnSince`, `turnUntil` | the harness's events through its door | in a turn or not, since when, and the time the turn claim lapses unless an event within the turn renews it |

The baseline is written by board code alone: the receiver is the board's process, whatever started it, and a harness's
end may also come from a board command its door runs on the event that means the harness is ending; which event, and
which of its reasons, is data in the harness's row. The layer is written only by the harness's door.

**The state is a pure function of the record, the reader's clock, and whether the recorded harness process lives**,
never stored. Whether it lives is `alive`, `gone` or `unknown`: a reader on the recorded host checks the process id and
its start time; a reader elsewhere answers `unknown`.

| State | When | Since |
| --- | --- | --- |
| `offline` | `ended` is set, or the harness process is `gone` | `ended`, or the last sign of life the record holds where `gone` is found by a check: the latest of the waiter's renewal or end, the turn's start and the layer's last event |
| `working` | not offline, and a turn claim not lapsed (`turnUntil` ahead) | `turnSince` |
| `listening` | not offline or working, and a waiter attached (`until` ahead) | the later of the turn's end and the waiter's arming |
| `deaf` | otherwise | the last sign of life, a lapse included, or unknown where the record holds none |

A turn claim from a harness process known to be gone does not count. `present` is `working` or `listening`. A new
read, `board state <id>`, prints `{ state, since }`.

**Each writer changes only its fields**, each write a compare-and-set of the record, retried on conflict, on both
boards. **A session's events do not overwrite another session's record**: an event whose session is not the record's
is ignored, except a receiver arming for a new session, which takes the record (the member's one waiter is the one armed
last; of receivers arming at once, the first whose arming lands), and `board heartbeat`, which takes a record that reads `deaf` or `offline`. So a layer event from an old process cannot mark a newer session working or idle.

**Refusals.** Written only from the member's state folder on the local board and only with its credential on NATS,
refused `not-granted` otherwise. A record that does not parse is read as no record: `deaf`, since unknown.

**The armed receiver is part of the record.** A receiver arms by recording `waiter-armed`, which makes it the
record's waiter: the member's one receiver, attached while its lease is live and kept once it ends. The arming names the receiver it found armed, and lands only
where the record's waiter is still that one or there is none, so the first of two armings wins and an arming made again after a newer one is
left out. Only the armed receiver's renewal and end are admitted.

**The baseline is ordered by the record, not by a clock.** Each change is committed on the record it read, so the
events land one after another. A receiver's events apply while the record names it and holds no end of it, a harness's
end applies once to the record of its process, and the last heartbeat to land is the one presence follows. A turn's
events come from hooks that nothing shows to run one after another, so the layer keeps their clock's order.

It replaces the heartbeat file and key; `board heartbeat` remains as a renewal of the waiter lease, for a member with
no harness. A board written before this effort has no records, so every member reads `deaf` until its next receiver
arms.

### P-LAYER: each row says which of its harness's events mean what

A row gains `events`, a map from the harness's own event names to one of three meanings: `turn-started`, `in-turn`
(renews the turn claim), `turn-ended`. One door, `board-state --as <id> --harness <name> [--session <id>] [--event
<name>]`, reads the event on standard input as the row's other doors do, takes its meaning from the row, and writes
it. A harness whose event already runs a door, as Claude Code's `UserPromptSubmit` runs the receiver, has that door
write the meaning too, so no event runs two commands. Kinds are data: a new harness is a new row and a new map.

| Row | turn-started | in-turn | turn-ended |
| --- | --- | --- | --- |
| `claude` | `UserPromptSubmit` | `PreToolUse`, `PostToolUse` | `Stop`, `StopFailure` |
| `pi` | `agent_start` | `turn_start` | `agent_settled` |
| `codex` | `UserPromptSubmit` | `PreToolUse`, `PostToolUse` (M2) | `Stop`, `Interrupt` |
| `agy` | `PreInvocation` | `PostInvocation` | `Stop` |

The turn claim lasts `leases.turn`, default 600,000 ms, from its last event. A turn with no event for longer, as one
long tool call, or a layer a harness release broke, falls back to the baseline: that is the worst case the owner
accepted. Session end is not a layer event: the baseline sees it.

### P-UNDELIVERABLE: the could-not-deliver fact

A fourth fact kind, `undeliverable`, beside `delivered`, `read` and `answered`. Its record carries two more fields,
`state` and `since`, the member's state at the moment it was written; the record's shape is per kind, so no other fact
gains them. A message has at most one. The recorder's view and spans carry it with its state and since.

**The answer explains itself.** A sender learns of the fact from a command's answer, usually without having read this
repository's documents, so the answer says what the fact means in this system and what to do about it. `board facts`
shows it as `{ "undeliverable": { "at", "state", "since", "means" } }`, where `means` is one sentence of the board's,
naming the state: that no session of the member could be handed the message for the bound; that the message stays on
the board unread and reaches the member's next session or run without being sent again; that posting it again makes
a second message the member will read as well, while posting with the same `--id` is the same message and changes
nothing; and that a read recorded later means it was read after all. `board state` likewise answers with a `means`
for each state. The wording is the board's, held in one place beside the fact kinds, and a test pins each part of it.
The README states the same as a principle of the system for readers of its documents.

**A post's outcome** is `read` where its read is held, otherwise `undeliverable` where that is held, otherwise none
yet. A read after an undeliverable is recorded as any read is: the fact said nothing could hand the message to a live
session for the bound, and the read says it was read after all, as a resumed session does. Both stay true.

**A recipient's reply shows its message was read.** A member replies only to what it was shown, so where the
recipient's reply finds no read on the message it answers, the reply's own decision records one, in the commit that
holds the reply and the answer. A message answered by its recipient is therefore never held unread. A reply by anyone
else records no read.

### P-DECIDE: when the forwarder writes it

**The baseline decides.** A message to a member is **out of reach** while it is unread and either no waiter is
attached, or a waiter is attached and the message was already handed to the run that waiter serves: a session holding
a message it was handed and did not read has dropped it (a hand-over that failed, a wake whose receiver was killed
between its commit and its exit, a wake an earlier process's receiver committed into a new run). The four baseline
observations decide it. A waiter counts as attached only while its lease is live and its harness process is not known
to be gone, so a receiver that outlives a crashed session behind a shell no longer makes the member look reachable.

**The layer only holds it back.** While the member is `working`, the clock does not run: a turn in progress reads what
reached it. A lapsed or absent claim holds nothing back.

A pure rule, `undeliverableNow({ message, handedAt?, state, now, bound })`: the message has neither a read nor an
undeliverable fact, it is out of reach, the member is not `working`, and `now` is at least `bound` past the moment it
was last in reach or held back: the latest of its delivery, the state's since, and its hand-over. The forwarder
applies it each pass to each member's unread messages, reading the member's record and wake record, and appends a fact
for each that holds, with the state and since it computed.

**A failed hand-over is handed again, and its clock keeps running.** A command row whose hand-over fails releases the
message, so the run's receiver hands it again at its next look. The release does not make the message in reach again:
a message handed to a run and not read is out of reach from its first hand-over to that run, whether that hand-over
worked or failed, and a retry does not move that moment. A command that keeps failing is retried until the bound runs
out, and then the message is undeliverable like any other; a retry that works later still ends in a read.

The bound is a lease of the board's, `undeliverable` under `leases`, default 300,000 ms. It is longer than the gap an
exit row leaves between a wake and the turn that re-arms, and long enough that a person typing to a held Claude Code
wake usually comes first.

**The forwarder stays while a message waits for its outcome.** A message without its outcome is work: on the local
board a pass that holds one is not idle in the sense of `forwarder-on-demand`'s idle spell, and a board command that
finds no forwarder starts one, as that effort makes it. A NATS forwarder is supervised and does not end idle. Built
once `forwarder-on-demand` is on `main`.

### P-VIEWS: on the local board, members read published views, never the record

**The problem.** Under SQLite's rollback journal, a member's process paused while it holds a read of the local record
open (Ctrl-Z, a sleeping machine) stops every commit, so nothing is delivered and no post is answered. Write-ahead
logging was measured and does not serve: once a forwarder closes cleanly, a member without write access to the board
folder cannot read until a forwarder runs again.

**The primitive.** The forwarder alone opens the record. The record stamps every change it holds with the numbered
commit that made it, and every view is a function of one commit alone, so any forwarder publishing that commit writes
the same text. Members read the board as of one commit, the one the publication mark names. A member's read is then a
plain file read that takes nothing another process waits on.

**The parts.**

- **A pure views core.** It takes one commit's rows and returns the files that commit publishes. It touches no file,
  process, socket or clock.
- **Commit files.** One file per commit holds the posts and facts that commit recorded, written whole, with one
  sync. Its content depends on the record alone, so writing it again, to repair it, gives the same text. A publication
  then costs a fixed number of syncs whatever the commit holds.
- **A member's heads.** One per commit that touched the member, rewritten only to repair it: its unread and
  unacknowledged messages as of that commit. It is bounded by what is outstanding, not by history. Heads older than the
  member's head at the mark are removed once the mark has passed them.
- **Refusals.** A refusal of a member's request is its own view, written once.
- **Source pages.** Pointers in record order, each naming the commit file that holds its message, for the sender and
  recipient histories that `board posts` and the recorder read.
- **The publication mark.** It names the last commit whose views are all written, and is what members read at. It
  also says which record the views describe, by a token the record gives each commit. Views of any other record, as
  when an older copy is put back, are set aside and the record in place is published again.
- **The publication step**, a door of the forwarder's. It publishes each commit after the mark in turn: the commit
  file, then pages, heads and refusals, then, once every folder that gained an entry is synced, the mark. Views are
  written only while the forwarder holds the record for writing, so one process at a time writes them.
- **One reader of views.** Every local read goes through it. It binds the read to one mark, takes the member's newest
  head at or before it. A read starts again only when the mark has moved since it began, so the forwarder's progress
  bounds its retries, and a head removed while the mark stands still is refused as damage. The local adapter's reads answer from it and
  apply the grants as they do today.

The views live in a folder the board's owner owns. Who may read what is unchanged: every board user can read the record
today and each command applies the grants, and the views keep that model.

**What it guarantees.**

- **A view holds nothing uncommitted.**
- **A member never sees part of a commit.** It sees a commit whole once the mark covers it, and nothing of it
  before.
- **A view names no message whose commit file is absent.**
- **A forwarder's lease outlasts its pass.** It renews the lease between the steps of a long pass, so a starter never
  takes a forwarder still at work for a dead one.
- **No view regresses.**
- **A member's own post or read is answered recorded only once the mark covers it**, so every member's views show it.
  This is the read-after-write the port suite asserts on both boards.

**What a read answers when the record cannot be reached.** It answers from the last views. A read whose board has a
killed forwarder's half-made decision in its record, with no forwarder to be had, answers the last published state.
That state never held the half-made decision. Posts and reads still queue and wait as they do today.

**No backwards compatibility.** Only test boards predate this part. A board written before it is not read through the
views, and nothing migrates it.

**Residuals.** A forwarder stopped while it holds the record is ended by the next one once its lease lapses. What
remains is a holder no forwarder can end: a program outside the board, a forwarder on another host, or one that has not
yet named its process. Later commits and views wait for it, and `TECH_DEBT.md` records it. The NATS board is unchanged:
a stopped client holds nothing its server waits on.

### P-SELF-EXPLAINING: every command and every answer explains itself

**An agent learns the board by using it, not by reading its documents.** That is a principle for any interface agents
consume, stated in `AGENTS.md` for whoever builds here and in the README for whoever uses the board, and every command
the package ships is brought to it:

- **`--help` on every command and every subcommand** prints that command's whole contract: its usage, what it does,
  what it prints, and what it refuses. `board post --help` answers as `board --help` already does for the whole
  command, rather than being refused.
- **A command or subcommand that needs arguments, run with none,** prints its contract, as `--help` does, whatever level
  it sits at, exiting as a bad invocation does, so a script that forgot its arguments is not told it succeeded. One that
  needs none, as `board keep`, runs.
- **An invocation missing what it needs** is refused as today, `bad-invocation`, and its answer carries the same
  contract beside its `why`, so the first wrong try teaches the right one.
- **An answer that carries a state or a fact the caller must act on** says what it means and what to do (`means`,
  P-UNDELIVERABLE), as a refusal already says `why`.
- **A door a harness runs** answers its harness's shape on its event, as it must; its `--help` and a bad invocation
  still print its contract, on standard error where standard output belongs to the harness.

The contract has one source per command, the table `--help` already prints from, so `--help`, a bad invocation's
answer and the README's command forms (which `check:docs` already holds to `--help`) cannot differ. One test walks
every command and subcommand in that table, so a command added later meets the principle without a case of its own.

### P-SECOND-WAKE: a candidate, tested, not required

An installation-configured wake command, run by the forwarder before it writes an undeliverable fact, was the
candidate. M5 found that the only outside wake for Claude Code, pi and agy is keystrokes into the session's terminal
pane, which join whatever is half-typed there, and that a command naming the session starts a second process that
splits the conversation. The part is dropped: the undeliverable fact already tells the sender.

### P-DOORS: one built door per harness

Each door is built into `dist/` beside the commands, checked by `check:dist`, and is what the real-harness flow
installs. A door translates and does nothing else, and fails open: whatever the board could not do is told to the
session's user by the harness's own means, and the session goes on. No hook waits on the board past one short bound, but
for Codex's `SessionStart`, which waits for its receiver to arm.

**A shown read is kept until the board answers about it.** Some harnesses show a prompt to a hook once, so a read that
failed once would be lost for good. Every door runs one read step, which keeps each id on the machine before anything
waits on the board, asks for every id kept, and lets go those the board answered about. The member's receiver asks for
the rest again as it renews. Its order, its deadline and its outcome are one rule for every harness.

- **Claude Code:** a plugin folder whose hooks run the receiver on `SessionStart` and `UserPromptSubmit`, `board-read` on
  `UserPromptSubmit` as a hook the prompt waits on, since Claude Code shows its user nothing a background hook says, and
  `board-state` on the row's other mapped events. In print mode (`claude -p`) the
  harness ignores a background wake and the hook would block the run, so the door arms no receiver there; such a
  run's messages wait for the member's next session, and the undeliverable fact covers the gap.
- **pi:** an extension file. On `session_start` it runs the receiver with `--session-start <reason>` as its child; when a
  user message enters the conversation the model is shown it runs the receiver, and once the model has answered a request
  it runs `board-read` on the conversation that request carried, since a message in the conversation of a turn cut short
  was shown to no model (`input` fires when a follow-up is typed, up to a turn earlier); when a receiver exits 0 with `text` it calls `sendUserMessage(text, {
  deliverAs: 'followUp' })`; on the row's mapped events it writes their meaning; on `session_shutdown` it ends its
  receiver. The member comes from `BOARD_MEMBER`, as for agy; without it the extension does nothing.
- **agy:** the existing plugin, gaining the mapped events.
- **Codex:** a hooks configuration that runs `board-read` and `board-state` on its events and starts the long-running
  receiver at `SessionStart`. A Codex member runs embedded (`--no-daemon`): in the default mode its sessions run in a
  shared daemon that outlives the terminal, is every hook's parent, and ends a session only when it unloads the thread,
  so the board could not see the session's end.

### P-CONTRACT: the harness contract document

A document at the repository's root, `HARNESSES.md`, that someone adding or maintaining a harness acts from. For each
supported harness: the events the board uses and the meaning it takes from each, the hand-over mechanism, where the
session and a new run come from, where read comes from, the door and how it is installed, and each mechanism the
harness does not offer. Then what a new harness must offer to reach parity: a way to keep a waiter beside the session
that is the harness's child, a hand-over that reaches the session idle and busy, a session id, a prompt-side text or
transcript that read can come from, and turn events for the layer. Each requirement names the row field it fills.
`check:docs` checks that the document names each row and each event in each row's map, and nothing a row does not
hold. `AGENTS.md` points to it.

### P-REAL: each harness run for real, in every full gate

One flow file per harness, run against the built commands inside `full-gate`. Each runs the real installed harness in a
terminal, with its built door installed, against a board in a temporary folder with short leases. **The harness's model
is scripted:** a small server on the machine's own loopback answers in the harness's model interface, so a case decides
when a turn runs, which tool it calls and when it ends, with no login and no model turn paid for. **The harness runs in
state of the test's own**, its configuration, sessions and trust in a folder under the operating system's temporary
folder, with nothing inherited from the environment the tests run in, and its calls to any other host refused. It covers
the sunshine path of every event and hand-over the row uses, and one handling case that needs a real process:

| Case | Covers |
| --- | --- |
| a session starts, is woken idle, reads and replies | the start event, the waiter, the hand-over idle, the read |
| a message posted mid-turn is read | the hand-over busy, the turn events |
| compaction keeps the run (where offered) | the run rule on compaction |
| resume, continue and fork each take up the session and are handed what it had not read (where offered) | the run rule on resume and continue; a fork is a new session, handed what its parent left unread |
| the harness process killed outright: the post ends undeliverable `offline`, then the resumed session reads it | the baseline, end to end |

Each case asserts board facts and the member's state, never what a model was scripted to say. Each harness's cases share
sessions where they can, so its file stays small and quick, and the files run side by side. A harness that is not
installed is left out, and the run says which one and why. All logic stays in pure cores with unit tests; these flows
prove only that the real harness does what its row says. What a harness adds to the driver is a row of data: how it is
pointed at the scripted model, where its state lives, what it asks at first start, and how it is told to compact,
resume, continue and fork.

**No test plays a harness.** The stand-in harness sessions, hosts, processes and commands, and the cases that replay a
harness's events into a hook command, are removed in the change that lands these flows. What they proved about a harness
is proved by the flows, and any rule they varied is a unit case of the core that owns it. The recorded events stay as
values for those unit cases.

## 6. Reach

- **`board present`** answers from the record instead of the heartbeat; its meaning is unchanged.
- **`board heartbeat`** renews the waiter lease instead of writing a heartbeat.
- **`board facts`** and the fact record gain `undeliverable`; a consumer that listed the three kinds meets a fourth. The
  recorder's view gains `state` and `since` on the facts table; a view made before this effort is refused (`bad-view`)
  or migrated, the builder's call, stated in the README.
- **The forwarder's pass** reads every member's record and wake record, checks harness processes on its host, and holds
  its run while a message waits for its outcome. On NATS it already holds the account and reads both.
- **A command row's failed hand-over** is handed again in its run.
- **The agy plugin's `Stop` decision** reads `present`, now derived from the record.
- **Every command's `--help` and bad invocation** answer with the command's contract; a caller that parsed the refusal of `board <subcommand> --help` meets an answer instead.
- **Configuration** gains `leases.undeliverable` and `leases.turn`.
- **The full gate** runs each installed harness against a scripted model and names any harness it left out, so a
  machine that ships needs each harness installed, and none signed in.
- **The stand-in harness sessions** and the cases that replay a harness's events are removed (P-REAL).

## 7. Acceptance criteria

Ids continue the agy effort's. Each is a case in the package's suites; A29 is the real-harness flows.

| Id | Claim | Scenario |
| --- | --- | --- |
| A21 | A member's state is the pure function of its record, the clock and the harness process. | Each row of the state table from a hand-written record; a lapsed waiter is `deaf` from its lapse; a `gone` process is `offline` whatever the leases say; a turn claim from a `gone` process counts for nothing; a lapsed turn claim falls back to the baseline. |
| A22 | Each writer changes only its fields, and only for its session. | A renewal racing a turn's end keeps both, on both boards; an old session's layer event leaves a newer session's record; a receiver arming for a new session takes the record. |
| A23 | The record is the member's alone. | Another member's process writing it is refused `not-granted`, on both boards. |
| A24 | A message out of reach for the bound gets one undeliverable fact with the state and since at that moment, and the layer only holds it back. | No waiter writes it; a dropped hand-over with a waiter writes it; `working` holds it back, and a lapsed claim does not; with the layer absent altogether every out-of-reach message still gets it; a read before the bound means none; a second pass writes no second; a read after it is recorded and both show. |
| A25 | No message ends in neither fact while the board is in use. | A local forwarder that would end its idle spell with an unread message to a deaf member keeps forwarding until the fact is written. |
| A26 | Each row's events mean what its map says. | For each row, each mapped event through its door writes its meaning, and an unmapped one writes nothing. |
| A27 | Each door is built and fails open. | `check:dist` fails where a door is stale; each door without `BOARD_MEMBER` touches no board; with a board refusal each answers its harness's valid shape. |
| A28 | pi's shipped extension keeps the `pi` row's contract. | A real pi session with the built extension is woken, marks read and writes its turn events through it (P-REAL). |
| A29 | Each supported harness does what its row says, against real sessions, in every full gate. | Each harness's flow (P-REAL), run in `full-gate` on the installed version; a case a harness cannot pass is fixed or the harness declared unsupported (§2). |
| A30 | The parity rule and the contract are the repository's instructions. | `AGENTS.md` states the rule and points to `HARNESSES.md`, `CLAUDE.md` is a symlink to it, and neither names another project; `check:docs` fails where `HARNESSES.md` and a row's map disagree. |
| A32 | An answer carrying an undeliverable fact or a state says what it means and what to do. | `board facts` for an undeliverable message carries `means`, which names the state, says the message stays waiting for the member's next session, that a plain re-post is a second message and the same `--id` is the same message, and that a later read means it was read; `board state` carries `means` for each state. |
| A33 | Every command explains itself. | For every command and subcommand in the table the commands print their help from: `--help` prints its usage, what it does, prints and refuses; run with no arguments, where it needs some, it prints the same; an invocation missing a required argument is refused `bad-invocation` with the same contract beside `why`; a command added to the table with no contract fails the case. |
| A31 | A command row's failed hand-over is handed again, and its clock keeps running. | A receiver of the codex row whose hand-over command fails once hands the message again at the next look; a message whose hand-over keeps failing is undeliverable once the bound has passed since its first hand-over. |

## 8. Left to the builder

- How the record is stored on each board, its compare-and-set, and whether the wake record's file holds it locally.
- How a process's start time is read on each platform, within M6's result.
- The name and output of the state read, within `board <subcommand>`.
- How the recorder's view takes the new columns.
- Each door's file layout and install instructions, in the README and `HARNESSES.md`.
- The real-harness flows' terminal driver and scripted model, and how their cases share sessions.
