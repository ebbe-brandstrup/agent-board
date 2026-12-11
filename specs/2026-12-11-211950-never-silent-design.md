# Never silent: every post ends read or could-not-deliver, in every harness

**Journal:** [`.journals/2026-12-11-211950-never-silent.md`](../.journals/2026-12-11-211950-never-silent.md), which holds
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

- A member's state, working, listening, deaf or offline, and since when, is one current record per member that its
  harness's events overwrite. `board present` and a new read of the state answer from it.
- A message that stays unread while its member has had no receiver able to hand it over for a bound gets a
  could-not-deliver fact carrying the member's state and since when at that moment, shown by `board facts`, kept in the
  lasting record and in the recorder's view.
- Every supported harness ships its door as a built artifact in `dist/`: Claude Code's hooks, pi's extension, agy's
  plugin, Codex's hooks. pi stops relying on an extension the integrator writes.
- Every claim above is seen working against a real session of each harness, each scenario run once with its result
  recorded, not only against a stand-in.
- The repository's own agent instructions state the parity rule.

**Non-goals.** Closing each `TECH_DEBT.md` deafness entry: each becomes visible as a fact, which is the claim, and each
entry is updated to say so. A history of a member's turns or presence: the state keeps no history. Retrying a failed
hand-over within its run.

**Anti-goals.** A could-not-deliver fact for a session that was reachable throughout, such as one in a long turn with
its receiver armed. A post that ends in neither fact because the forwarder that would have written it stopped. A
supported harness whose guarantees rest on a stand-in alone. A state record that grows with use.

## 2. The parity rule

**Every harness the board supports has the same guarantees, delivered by the same parts, each seen working against a
real session of that harness.** A harness is one row of data and one built door; the core has no branch per harness. A
scenario a harness does not offer (a harness with no fork has no fork to test) is recorded as not offered, which is not
a gap. A scenario a harness offers and the board cannot meet there is either met in this effort or the harness is
declared unsupported, its row and door removed and the README saying why; it is never left supported with a caveat.
The rule goes into a new `AGENTS.md` at the repository's root, with `CLAUDE.md` a symlink to it, naming no other
project.

## 3. What the harnesses offer

Known from the code, its journals and the installed harnesses (Claude Code; pi 1.8.0; agy 1.5.29; Codex 0.170.0):

- **F1. Claude Code** has `SessionStart` (source `startup`, `resume`, `fork`, `compact`, `clear`), `UserPromptSubmit`,
  `Stop`, `PreCompact` and `SessionEnd` hooks; `asyncRewake` wakes a session idle or busy.
- **F2. pi** runs an extension inside its own process. Its events include `session_start` (reason `startup`, `reload`,
  `new`, `resume`, `fork`), `input`, `agent_start`, `agent_settled`, `session_compact` and `session_shutdown`, which
  fires on Ctrl+C, Ctrl+D, SIGHUP and SIGTERM. `sendUserMessage(text, { deliverAs: 'followUp' })` delivers a message
  into the session, after the current run where one is running.
- **F3. agy** has `PreInvocation`, `PostInvocation`, `Stop`, `PreToolUse` and `SessionStart` hooks, all synchronous;
  `SessionStart` does not fire on resume and no session-end hook is known. Its receiver is a background command the
  agent starts at the plugin's request.
- **F4. Codex** names `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `Stop`, `PreCompact` and `PostCompact` hooks in
  its binary, has `resume` and `fork`, and `codex queue --thread <id> --message <text>` queues a message on a thread.
- **F5. A receiver detects its own session's end** when its parent process goes, for every row whose receiver is the
  harness's child.

Not yet measured, and measured first by the plan; each part resting on one names it:

- **M1.** Which `SessionStart` source `claude --continue` and `claude --resume` give from the command line, and whether
  `SessionEnd` fires when the terminal is closed (SIGHUP) and when the process is killed; whether the turn an
  `asyncRewake` wake starts runs `UserPromptSubmit`, idle and busy; and whether a `Stop` hook can run with
  `asyncRewake`.
- **M2.** For Codex: how hooks are configured for one user or session, what each hook's input carries (session id,
  prompt), whether `UserPromptSubmit` carries text queued by `codex queue`, and whether a queued message reaches an
  idle interactive session without anything typed.
- **M3.** For agy: whether a conversation's compaction, resume and closed terminal end the receiver with a signal it
  handles, whether a fork exists, and how long a turn runs with no hook event in ordinary use.
- **M4.** For pi: that an extension loaded from a package path keeps a receiver as its child across `agent_start`,
  `agent_settled`, compaction and `session_shutdown`, and which events fire on `--continue`, `--resume` and `--fork`.
- **M5.** For the candidate second wake path (P-SECOND-WAKE): whether, for each harness, a command the installation
  names can wake a session that its receiver cannot reach, sharing nothing with the receiver.

A measurement that contradicts a part stops the build and goes to the owner before any code rests on it.

## 4. Approaches

**Where the could-not-deliver decision is made.**

1. **Chosen: the forwarder, from the member's current state.** The forwarder is the only writer of the lasting record
   and already reads every member's requests each pass. A message to a member that has had no live receiver for the
   bound, while the message is unread, gets the fact. One pure rule over values the forwarder reads.
2. **A deadline per message from its post.** Rejected: a session in a long turn with its receiver armed is reachable
   throughout, and a deadline from the post would call that silence. The bound counts time unreachable.
3. **Derived when `facts` is asked.** Rejected: the roadmap wants the fact in the lasting record carrying the state at
   that moment; a derived answer would change with the state, and a later reader could not trust it.

**How "deaf" is known.** A state written only by events cannot see a receiver killed outright, or a harness that
crashed taking its receiver with it: no event would come. So the state record keeps the receiver's lease, renewed as
the heartbeat is today, and a lapsed lease reads as deaf from the moment it lapsed. Rejected: events alone, which leave
exactly the silent cases the effort exists for.

**How a harness reaches the board.** Chosen: one built door per harness in `dist/`, the probe installing exactly that
door. Rejected: shipping pi's extension alone, which leaves Claude Code and Codex supported by a paragraph of the
README, the gap the parity rule names.

## 5. The parts

The board's shape stands: a pure core behind one port, two boards, a forwarder that alone appends to the lasting
record, receivers that settle nothing, and a harness as a row of data. This effort adds one member record, one fact
kind, one forwarder rule and one door per harness, and replaces the heartbeat with the state record's lease.

### P-STATE: a member's state, one current record

One record per member, written only by the member's own processes, overwritten and never appended. It holds what the
member's events last said:

| Field | Written by | Meaning |
| --- | --- | --- |
| `session` | every event | the session the record is about |
| `turn`, `turnSince` | turn started, turn ended | whether the session is in a turn, and since when |
| `receiver` | receiver armed, receiver ended | the armed receiver, or none once it ended while armed |
| `until` | receiver armed, each renewal, a turn's events, receiver ended | the time the session's lease lapses: renewed by the receiver and by the events within a turn (P-DECIDE); a receiver that ends while armed and outside a turn sets it to its end, as presence is withdrawn today |
| `ended` | session ended | the time the session ended |

**The state is a pure function of the record and the reader's clock**, never stored:

| State | When | Since |
| --- | --- | --- |
| `offline` | `ended` is set | `ended` |
| `deaf` | not offline, and the lease is lapsed, or not in a turn with no receiver armed | the lease's lapse, the receiver's end, or the session's first event |
| `working` | a live lease, in a turn | `turnSince` |
| `listening` | a live lease, not in a turn, a receiver armed | the later of the turn's end and the receiver's arming |

`present` is `working` or `listening`: a receiver runs, or a live turn will arm one by its end. A new read, `board state <id>`,
prints `{ state, since }`.

**Each event changes only the fields it is about**, so a renewal never overwrites a turn's end and a turn's end never
extends a lease: each write is a compare-and-set of the record, retried on conflict, on both boards.

**A session's events do not overwrite another session's record.** An event whose session is not the record's
`session` is ignored, except the two that take the member up: a receiver armed (the member's one receiver is the
newest, as today) and a turn started. So a `SessionEnd` from an old process cannot mark a newer session offline.

**Refusals.** The record is the member's: written only from the member's state folder on the local board and only
with its credential on NATS, refused `not-granted` otherwise, as the heartbeat and the armed receiver are today. A
record that does not parse is read as no record (deaf, since unknown).

It replaces the heartbeat file and the heartbeat key; `board heartbeat` remains as a renewal of the lease, for a member
with no harness. A board written before this effort has no state records, so every member reads deaf until its next
event, which costs nothing but a could-not-deliver for a message already waiting to a member that never returns.

### P-EVENTS: each row says which of its harness's events mean what

A row gains `events`, a map from the harness's own event names to one of four meanings: `turn-started`, `turn-ended`,
`session-ended`, or none. One door, `board-state --as <id> --harness <name> [--session <id>]`, reads the event on
standard input as the row's other doors do, takes its meaning from the row, and writes it. A harness whose event
already runs a door, as Claude Code's `UserPromptSubmit` runs the receiver, has that door write the meaning too, so no
event runs two commands. Kinds are data: a new harness is a new row and a new map.

| Row | turn-started | turn-ended | session-ended |
| --- | --- | --- | --- |
| `claude` | `UserPromptSubmit` | `Stop` | `SessionEnd`; the receiver seeing its parent go |
| `pi` | `agent_start` | `agent_settled` | `session_shutdown`; the receiver seeing its parent go |
| `codex` | `UserPromptSubmit` | `Stop` | `SessionEnd` (M2) |
| `agy` | `PreInvocation` of a turn's first call | `Stop` that sends nothing back | the receiver seeing its parent go (M3) |

Compaction is not an event of its own: it happens inside a turn (`working`) or between turns (`listening`), and a run
it keeps keeps its receiver (Claude Code's `compact` source, pi's `session_compact`).

### P-UNDELIVERABLE: the could-not-deliver fact

A fourth fact kind, `undeliverable`, beside `delivered`, `read` and `answered`. Its record carries two more fields than
the others, `state` and `since`, the member's state at the moment it was written; the record's shape is per kind, so
no other fact gains them. A message has at most one, like every other kind. `board facts` shows it as
`{ "undeliverable": { "at", "state", "since" } }`, and the recorder's view and spans carry the same.

**A post's outcome** is `read` where its read is held, otherwise `undeliverable` where that is held, otherwise none
yet. A read after an undeliverable is recorded as any read is: the fact said no session could be handed the message at
that moment, and the read says it was read after all, as a resumed session does. Both stay true.

### P-DECIDE: when the forwarder writes it

**A message is in reach** while something will hand it to a live session or that session will read it:

- its member is `working`: a turn is running with a receiver armed, and that turn reads what reached it; or
- its member is `listening` and the message has not been handed to the current run of the member's session: the live
  receiver will hand it over.

**It is out of reach** otherwise: its member is `deaf` or `offline`, or its member is `listening` while the message was
handed to the session's current run and is still unread. A listening session holding a message it was handed and did
not read has dropped it: a hand-over that failed, a wake whose receiver was killed between its commit and its exit, a
wake an earlier process's receiver committed into the new run. Those are the `TECH_DEBT.md` cases where the member
looks reachable and one message is not, and they fall under the same rule as a deaf member rather than a rule of
their own.

A pure rule, `undeliverableNow(message, its hand-over, member state, now, bound)`: the message has neither a read nor
an undeliverable fact, it is out of reach, and `now` is at least `bound` past the moment it went out of reach: the
latest of its delivery, the state's since, and, for a dropped message, its hand-over. The forwarder applies it each
pass to each member's unread messages, reading the member's state record and wake record, and appends a fact for each
that holds, with the state and since it read; a dropped message's state is written as `listening`, and its fact says
it was handed over.

**A session in a turn keeps its lease and arms a receiver no later than its turn's end.** That is the invariant every
row keeps, so `working` is in reach for as long as the turn runs, however long, and a session that crashes in a turn
lapses to `deaf` within one lease. The lease of a turn is renewed by the receiver where one runs, and otherwise by the
session's own events within the turn; each row's mechanism is set by measurement:

| Row | Lease within a turn | Receiver by the turn's end |
| --- | --- | --- |
| `claude` | the receiver armed by `UserPromptSubmit`; after a wake that lands mid-turn, `PreToolUse` and `PostToolUse` renew it (M1) | the turn a wake starts runs `UserPromptSubmit` where it does (M1); otherwise `Stop` arms one with `asyncRewake` |
| `pi` | the extension, which lives in pi's process, renews it for as long as the session runs | the extension arms the next receiver as soon as it has sent a wake |
| `agy` | `PreInvocation` and `PostInvocation` renew it | `Stop` sends the agent back to start one, as today |
| `codex` | the receiver runs for the session's life and never exits to hand over | the same |

A turn with no event for longer than a lease, as one long tool call under agy with no receiver, reads `deaf` until its
next event; M3 measures whether that is reached in practice, and a candidate, a closing line of the board's in agy's
wake asking the agent to start its next receiver first, is tried there. A row that cannot keep the invariant leaves its
long turns out of reach, which §2 treats as a scenario the board cannot meet.

**A failed hand-over is not left handed.** A command row whose hand-over fails removes the message from the run's
hand-overs, so the run's receiver hands it again at its next look; only a hand-over that may have reached the session
stays committed. That removes the Codex case by construction; the rule above still covers the windows that cannot be
removed.

The bound is a lease of the board's, `undeliverable` under `leases`, "a member briefly out of reach from one that
cannot be reached", default 300,000 ms. It is longer than the gap an exit row leaves between a wake and the turn that
re-arms, and long enough that a person typing to a held Claude Code wake usually comes first.

**The forwarder stays while a message waits for its outcome.** A forwarder that ends while an unread message has
neither fact would leave it in neither. So a message without its outcome is work for the forwarder: on the local
board, a pass that holds such a message is not idle in the sense of `forwarder-on-demand`'s idle spell, and a board
command that finds no forwarder starts one, as that effort makes it. A NATS forwarder is supervised and does not end
idle. This part is built once `forwarder-on-demand` is on `main`.

### P-SECOND-WAKE: a candidate, tested, not required

An installation may name a wake command in the configuration, `wake: { command: [...] }`, with `{member}`,
`{session}` and `{harness}` standing for their values. Before writing an undeliverable fact the forwarder runs it once
for that member and session; it shares nothing with the receiver. Whether it is built is decided by M5: it is built
only if a real session shows it reaching a state the receiver cannot, and otherwise the journal records what was tried
and the part is dropped.

### P-DOORS: one built door per harness

Each door is built into `dist/` beside the commands, checked by `check:dist`, and is what the probe installs.

- **Claude Code:** a plugin folder whose hooks run the receiver on `SessionStart` and `UserPromptSubmit` (as the
  README's settings do today) and `board-state` on `Stop` and `SessionEnd`. The README's settings example stays, built
  from the same hook list.
- **pi:** an extension file. On `session_start` it runs the receiver with `--session-start <reason>` as its child; on
  `input` it runs the receiver with the text, as the row says; when a receiver exits 0 with `text` it calls
  `sendUserMessage(text, { deliverAs: 'followUp' })`; on `agent_start`, `agent_settled` and `session_shutdown` it writes
  the meaning through `board-state`; on `session_shutdown` it ends its receiver. The member comes from `BOARD_MEMBER`,
  as for agy; without it the extension does nothing.
- **agy:** the existing plugin, gaining the turn events.
- **Codex:** a hooks configuration that runs `board-read` and `board-state` on its events and starts the long-running
  receiver at `SessionStart` (M2 decides how a Codex receiver is started and kept).

A door translates and does nothing else, and fails open: a board refusal is reported on standard error, and the
harness's session goes on.

### P-REAL: seen against real sessions

A probe, `probes/sessions.mjs <harness> <scenario>`, outside the gates, runs a real session of the harness in a
terminal multiplexer with its built door installed against a board in a temporary folder, posts to it, drives the
scenario, and waits for the post's outcome fact. It prints what it saw and exits 0 where the outcome is the one the
scenario expects. The scenarios, each run once per harness that offers it, with each result recorded in the journal:

| Scenario | Driven by | Expected outcome |
| --- | --- | --- |
| idle | post while the session waits for input | read |
| mid-turn | post while the session is in a long turn | read |
| compacting | post, then compact the session | read |
| held | post while the session cannot be woken (the row's known deaf case, as a hook timeout shorter than the renewal) | undeliverable, state deaf |
| crashed | post, then kill the harness outright | undeliverable; then read once resumed |
| terminal closed | post, then close its terminal | undeliverable, state offline; then read once resumed |
| resume, continue, fork | end the session, post, take it up again by each | read |

Each harness's real sessions cost model turns, so the probe is run by hand, never by a gate. The stand-ins stay, and
the suites keep proving the contract against them.

## 6. Reach

What this changes that other code and callers rely on:

- **`board present`** answers from the state record instead of the heartbeat; its meaning is unchanged.
- **`board heartbeat`** renews the record's lease instead of writing a heartbeat.
- **`board facts`** and the record's fact shape gain the `undeliverable` kind; a consumer that listed the three kinds
  meets a fourth. The recorder's view gains `state` and `since` on the facts table, and a view made before this effort
  is refused as another board's (`bad-view`) or migrated, the builder's call, said in the README.
- **The forwarder's pass** reads every member's state record and wake record, and holds its run while a message waits for its outcome. On NATS the forwarder already holds the account and reads both.
- **Each door gains the events that renew a turn's lease** (§ P-DECIDE's table); the frame format is unchanged.
- **A command row's failed hand-over** is handed again in its run, which `TECH_DEBT.md`'s entry on failed hand-overs then no longer describes for it.
- **The agy plugin's `Stop` decision** reads `present`, now derived from the record.
- **Configuration** gains `leases.undeliverable` and the candidate `wake`.

## 7. Acceptance criteria

Ids continue the agy effort's. Each is a case in the package's suites, run by the full gate, unless it says probe.

| Id | Claim | Scenario |
| --- | --- | --- |
| A21 | A member's state is the pure function of its record and the clock. | Each row of the state table from a hand-written record; a lapsed lease is deaf from its lapse; an ended session is offline whatever its lease says. |
| A22 | Each event changes only its fields, and only for its session. | A renewal racing a turn's end keeps both, on both boards; an old session's session-ended leaves a newer session's record as it was; a turn started by a new session takes the record. |
| A23 | The state record is the member's alone. | Another member's process writing it is refused `not-granted`, on both boards. |
| A24 | A message out of reach for the bound gets one undeliverable fact with the state and since at that moment. | Deaf and offline each write it; working never does, however long; listening does only for a message handed to the current run and unread; a read before the bound means none; a second pass writes no second; a read after it is recorded and both show in `facts`. |
| A31 | A session in a turn keeps its lease and has a receiver armed by the turn's end. | For each row's stand-in, a wake landing mid-turn leaves the member `working` until the turn ends and `listening` after; a turn whose session dies lapses to `deaf`; a Codex hand-over that fails is handed again at the next look. Probe: the mid-turn scenario in a real session of each harness. |
| A25 | No message ends in neither fact while the board is in use. | A local board whose forwarder would end its idle spell with an unread message to a deaf member keeps forwarding until the fact is written. |
| A26 | Each row's events mean what its map says. | For each row, each mapped event through its door writes its meaning, and an unmapped one writes nothing. |
| A27 | Each door is built and fails open. | `check:dist` fails where a door is stale; each door without `BOARD_MEMBER` touches no board; with a board refusal each answers its harness's valid shape. |
| A28 | pi's shipped extension keeps the `pi` row's contract. | A stand-in pi host loads the built extension and is woken, marks read and writes its turn events through it. |
| A29 | The guarantees hold against real sessions. | Probe: every scenario of P-REAL each harness offers, run once, its result recorded in the journal; a scenario that fails is fixed or the harness declared unsupported (§2). |
| A30 | The parity rule is the repository's instruction. | `AGENTS.md` states it, `CLAUDE.md` is a symlink to it, and neither names another project. |

## 8. Left to the builder

- How the state record is stored on each board, its compare-and-set, and whether the wake record's file holds it on the
  local board.
- The name and output of the state read, within `board <subcommand>`.
- How the recorder's view takes the new columns.
- Each door's file layout and install instructions in the README.
- The probe's terminal driver and how it drives each scenario per harness.
