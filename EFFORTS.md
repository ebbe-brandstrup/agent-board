# Efforts

Every development effort that has shipped in this repository, newest first. Each entry is a `### <slug> — <date>` heading under its month, prose about what the effort delivered and what it learned, and a line linking its design, its plan and its journal. A design or plan the effort did not produce is named on that line as `design: absent` or `plan: absent`.

What is queued next is in [`ROADMAP.md`](ROADMAP.md).

## 2026-12

### agy-receiver-attach — 2026-12-30

**Each `agy` conversation now keeps its own attached receiver id in its own folder, so another conversation taking the
member's record can no longer leave it without a receiver.** Previously, `board-agy-hook` read the member's single
record to tell whether its conversation's receiver had attached. With several conversations open in one `agy` process,
a second conversation taking that record before the first's next hook ran hid the first conversation's attaching, and
if that receiver then ended handing nothing over (after a failed model call), the first conversation stayed without a
receiver until its user typed.

- **Per-conversation attach record (`src/agy/attached-receiver.mjs`, `agyAttached`).** When a receiver is confirmed
  armed on the member's record (after `whyItMustEnd` passes) or cleanly enters standby for another conversation of the
  same process (`serving.session !== undefined`), `receiverWalk` emits `ASKS.attached` once. Dispatched by
  `harness.conversations` (`CONVERSATIONS_BY`), `agy` writes `{ receiver }` atomically (temp file + `rename`) into
  `<ANTIGRAVITY_APP_DATA_DIR>/brain/<conversationId>/scratch/agent-board-attached-receiver.json` when the conversation
  folder exists, failing open on filesystem errors while validating the `BoardId` up front; `claude`, `pi`, and `codex`
  use no-ops and keep identical behavior. Neither `BOARD_FORM` nor `ANSWER_VERSION` changed, and hooks still need one
  board operation (`REACH10`).
- **Precedence in `reachNow`.** `reachNow` prefers a fresh `presence.receiver` when the member's record is about this
  conversation, falls back to the conversation's own `attached` file when another conversation holds the record, and
  falls back to `before.armed` when no file exists.
- **Debt closed.** Removed the closed entries from `ROADMAP.md`, `TECH_DEBT.md`, and `KNOWN_LIMITATIONS.md`.

It learned that a fresh reviewer catches subtle state-machine seams that look obvious only in hindsight: a displaced
racer falling into `placeOnceReached`'s `no-board` standby could have overwritten the winning receiver's file, and
letting a stale scratch file shadow a fresher `presence.receiver` would have broken recovery whenever the scratch
folder was unwritable. Writing the multi-conversation simulation test before the fix also caught that a failed call
carrying a posted message bumps `prompts` and masks the bug — only a quiet receiver exit into a failed call reproduces
the `TECH_DEBT.md` failure at baseline.

[design](specs/2026-12-30-160000-agy-receiver-attach-design.md) · [plan](specs/2026-12-30-160000-agy-receiver-attach-plan.md) · [journal](efforts/2026-12-30-agy-receiver-attach/journal.md)

### owner-reads — 2026-12-29

**A program reading the board for its owner can now list and read every visible conversation across agents, see what
each thread is about, poll cheaply for changes, bound `board post` with a timeout, and read a local board without
starting a forwarder — all while keeping `ANSWER_VERSION = 1`.**

- **Cross-agent threads and `firstLine`.** `board threads --as <id>` now lists every thread the reader may see under its
  `read` and `inbox` grants alongside its own threads, newest visible message first, with an optional `--of <member>`
  filter and `firstLine` taken from the visible head post (trimmed, control-character-normalized, capped at 256 code
  units without splitting surrogate pairs). `board thread <thread> --as <id>` returns all visible posts in the thread
  with their facts. For threads the reader is not a party to, `unread` is `0` and `finished` is `false`; `board ask` and
  `turn-door` guard against filing into observed threads the caller is not a party to. Storage form bumped to
  `9-owner-reads`.
- **Cheap change detection (`revision` / `--if-changed`).** Every `board threads` answer carries an opaque `revision`
  token covering publication state and the reader's grants and retirements. Passing `--if-changed <revision>` returns
  `{ version: 1, unchanged: true, revision }` without reading thread entries or creating NATS consumers when nothing
  changed.
- **Bounded `board post` and release-line promises.** `board post` accepts optional `--timeout <ms>`; when the time
  limit arrives after the request is on the board, it returns `{ version: 1, id, pending: true, means }` (leaving the
  closed `queued` set unchanged), and on NATS a single deadline-bounded connection wrapper caps per-request waits and
  reconnects. `docs/cli-reference.md` and `README.md` now state the compatibility promises for `0.N.x`, `0.x`, and
  `1.x.y` release lines.
- **Quiet local reads.** Local `afterOpening` is split into three independent tiers (`reads`, `ownWrites`,
  `needingForwarder`) so read-only commands and own-record writes start no forwarder, and pure reads on an absent or
  unmade board folder create no folder or `form` file.

It learned that replacing multi-path incremental heuristics (local entry reuse beside computation, NATS incremental
grants diffing beside the facts loop, and scattered timeout clamps) with single-path designs eliminated entire classes
of seam bugs before a line of implementation code was written, and that enforcing the `no-restricted-syntax` and unit
purity lint rules early caught subtle timer and filesystem leaks immediately.

[design](specs/2026-12-29-183000-owner-reads-design.md) · [plan](specs/2026-12-29-183000-owner-reads-plan.md) · [journal](efforts/2026-12-29-owner-reads/journal.md)

### release-0-3-0 — 2026-12-29

**Release `v0.3.0`: four harnesses at full parity (Claude Code, pi, agy, and Codex), owner conversations as threads,
on-demand local forwarding, member retirement, inbox inspection, versioned CLI answers, and visible outcomes for every
message.** Compared with `v0.2.0`, this release ships everything merged across eleven efforts:

- **Google Antigravity CLI (`agy`) support and four-harness parity.** `agy` joins Claude Code, pi, and Codex with the
  same guarantees, built plugins and extensions under `dist/` (`dist/claude-plugin/`, `dist/pi-extension/`,
  `dist/agy-plugin/`, `dist/codex-hooks/`), `board brief`, `board agy-recipe`, `board-agy-hook`, transcript-based read
  tracking over a database copy, continuous receiver re-arming without exhausting agy's send-back cap, failed-turn
  recovery, and multi-conversation takeover by the conversation last prompted. `HARNESSES.md` states the contract and
  `check:docs` holds it to the code.
- **Every message ends in a visible fact.** Alongside `read`, the forwarder records `undeliverable` (with the
  recipient's state and `means`) when no session has been in reach for five minutes, and `returned` (naming the
  successor) when a member is retired with unread messages. `board state` and `board-state` track each member as
  `working`, `listening`, `deaf`, or `offline`. Local commands read published views so only the forwarder opens
  `record.sqlite`, and every command carries a self-explaining `--help` contract and `means` guidance.
- **On-demand local forwarder.** Any `board` command run by the board folder's owner starts a detached local forwarder
  automatically, held to one per board by an OS claim lock and exiting after five minutes idle, with systemd and
  launchd recipes for NATS and multi-user local boards.
- **Owner conversations as threads.** Prompts typed to an agent in any supported harness and the agent's closing
  answers become threads on the board (`board-turn`, `board threads`, `board thread`, `board ask`, `board typed`,
  `board file`, `board place`, `board finish`, `board reopen`). Posts gain `--field`, `--question`, and `--attach`
  (with `files` grants); grants gain prefix addressing (`run/*`), `record` (`verifiedBy: "recorded"`), and member
  metadata (`project`, `effort`, `role`, `board members`).
- **Member retirement and inbox reading.** Setting `retiredTo` in grants refuses new posts (`retired`, naming the
  successor) and returns unread messages to their senders. `board inbox` (and `inbox` grants) lets an authorised
  member inspect another's received or unread messages without marking them read. NATS credentials support up to
  1 MiB (`max_control_line`).
- **Versioned `board` answers and documentation.** Every JSON value `board` prints carries `"version": 1`, and
  `board keep` validates `board issue`'s output by it. `README.md` was rewritten with split guides under `docs/` and
  narrated walkthroughs; `KNOWN_LIMITATIONS.md` records accepted harness limits; `TESTING.md` and the gate rework
  brought a fast, flake-free full gate.

**Upgrading from `v0.2.0`.** Commands and forwarders of different versions do not share a board, and `v0.3.0` stores
boards in form `8-prompted`, refusing boards made by `v0.2.0` or earlier (`bad-record`). To upgrade:

1. Stop any running forwarder before upgrading, and start it again from the `v0.3.0` build (an on-demand local
   forwarder ends by itself after its idle spell).
2. Start boards anew: use a new folder for a local board, or a new NATS account provisioned fresh with `board provision`.
   Remove any existing recorder SQLite view (and its `-wal` and `-shm` files) so `board-recorder` rebuilds it.
3. On a NATS board, any credential printed before `"version": 1` was added to `board` answers is refused
   `bad-credential` by `board keep`. Issue each member's credential again with `board issue` and restart `board keep`
   with the new output (and raise `max_control_line` to 1 MiB on the NATS server where large grant sets are used).
4. Point each harness at the `v0.3.0` build under `dist/` (re-trusting Codex hooks if edited) and restart running
   sessions.

It learned that checking `package-lock.json` beside `package.json` pays off even on a version bump: three binaries
added since `v0.2.0` (`board-agy-hook`, `board-state`, `board-turn`) had never been reflected in `packages[""].bin`
and were brought back into sync here.

design: absent · plan: absent · [journal](efforts/2026-12-29-release-0-3-0/journal.md)

### release-readiness — 2026-12-29

**An agy session stays in reach however many messages come without a pause, and every answer of `board` says which form it has.**
agy lets a hook send its agent back ten times in one turn, and the board started each next receiver that way, so a member
written to faster than it answered went deaf until its user typed. Its agent is now asked at the model call that shows it a
message, which spends no send-back. On the real agy a session reads twelve messages, each posted as the last is read, and
goes on listening, and a message handed over while a model call fails is read with nothing typed.

Every value `board` prints begins with a version, one whole number that rises only where a program written for the number
before could be wrong, and `board keep` reads `board issue` by it. `board post --help` says what form `--id` takes, with an
example the board takes.

It learned that each hole in the asking had one shape: something remembered stood for a fact it was not. A request that had been made stood for a
receiver that ran, the member's record for the conversation's own receiver, and a process that could not be read for
another one. Each went away once the fact itself was kept, and none by adding a condition. Most were found by simulated
runs drawn at random, with calls that fail and processes that end, before any was seen in a session. And it learned to break a new
test on the real program: the case that no turn's end asks was green while one did, as agy puts words of its own before what a hook says.

[design](specs/done/2026-12-28-203000-release-readiness-design.md) · [plan](specs/done/2026-12-28-203000-release-readiness-plan.md) · [journal](efforts/2026-12-28-release-readiness/journal.md)

### robust-gate — 2026-12-28

**A failing full gate now means a fault.** The gate had failed on branches that touched nothing the failing tests cover, so
six readers went through every integration and flow case for what could fail by timing, order, load or a shared resource.
What they found came down to four causes: a real time limit that runs while the case still has to reach its step; one
process's progress taken as proof of another's; a cleanup that a failure cuts short; and a fixture doing by hand, less
well, what the board does. Each was removed and not given more time. A case brings its moment about by an event, a rule
sits in a unit case on a clock the case steps, and one watchdog is the only bound on a wait.

About as much was wrong with the board as with its tests, and that is mended too. A command ends once it has answered, and
its time limit holds against a server that never answers. A member is refused by grants read after its request was found.
Local views that go missing are put back whole, in one step. Of several conversations in one agy process, the one last
prompted gets the messages, and another takes over once it has left. The last of these changed what a board stores, so a
board of an earlier form has to be started anew.

It learned that a flaky test is worth believing: most of these faults had been seen before as a test that failed once. It
learned that a repair needs a reader as much as a feature does, as several of the first repairs were wrong in a way that
only a reader who ran them found. And it learned that a test is not shown to be spare by reading. Six behaviours lost their
only guard as cases were cleared away, each judged to be held elsewhere, and only breaking the code behind every deleted
case showed it.

design: absent · plan: absent · [journal](efforts/2026-12-28-robust-gate/journal.md)

### agy-double-handover — 2026-12-27

**An agy session is shown each board message once, also where the message was already waiting as its receiver started.** The
board had handed the message over once all along. agy shows its model what a command printed while its call waited on it,
and all of the output again once the command ends, so a receiver that printed just inside that wait and ended just
outside it had its message shown twice. A receiver takes about that long to start and find a waiting message. It now
hands nothing over until agy has looked. An agy session is also asked again to start its receiver where the first asking
reached it beside a message and it answered the message alone, which used to leave it out of reach until its next prompt.

It learned that a failure seen once can be made to happen at will once its two moments are known: what the failing run
printed named one process shown in two places, and moving a command's print and its end across agy's wait gave the
failure every time. It learned too that a probe can cause what it measures. A delay meant to start the receiver late ran
after it instead and held its process open, which drew the window hundreds of milliseconds wide where it is one or two.
And the first fix, right in itself, moved every wake to where turns end and so made a rare race common; only running it
over many messages against the real agy showed that.

The full gate then failed on something else, agy itself crashing, which led to a second repair: the board no longer opens
the database agy keeps its conversations in, only a copy, as opening it was seen to go with such crashes.

design: absent · plan: absent · [journal](efforts/2026-12-27-agy-double-handover/journal.md)

### retire-and-inbox — 2026-12-26

**A member whose work is done is retired by naming its successor in the grants table, and a member may be granted another's
inbox.** A post to a retired member is refused with whom to write to instead, and what it had not read is returned to its
senders, a third way a message ends beside read and undeliverable. Its text stays, and a read that comes late is still
recorded. Whatever answers about the member names the successor. `board inbox` lists what was sent to a member with what
became of each message, or only what is unread, so a coordinator sees what its agents have not read. Both work alike on a
local and a NATS board. A NATS credential may be up to 1 MiB, so a coordinator can hold the inboxes of hundreds of agents.

It learned that a new reader breaks what assumed there were two. Everything that took "who may see or answer this message"
from its sender and its recipient was right until an inbox could be granted. An agent's answer to its owner was then lost
once its coordinator had replied, and a recorder refused its own view, both in code the change never touched. Every review
of a single task passed them; a reader sent to look only at what the change meets found them. It learned too that a rule
written among calls to a server cannot be seen to fail. The step that returns messages was first built that way and four of
its rules could be broken with every test green; as a walk of plain values, both boards share it and unit cases hold it.

[design](specs/done/2026-12-25-120857-retire-and-inbox-design.md) · [plan](specs/done/2026-12-25-120857-retire-and-inbox-plan.md) · [journal](efforts/2026-12-25-retire-and-inbox/journal.md)

### owner-threads — 2026-12-25

**What the person who owns an installation says to any of their agents, and what the agent answers, is a thread on the
board, one for each thing they ask for.** They type in the agent's own session, or write from a program that reads the
board as them. Either way one read lists every thread across every effort, with who is in it, what is unread and
whether it is finished. The agent is told which message its prompt is and can say which ask its reply is for, and what
was filed wrongly is moved. A thread has a given id, and where a post is filed, what a thread is about and whether it is
finished are facts beside it, so nothing is derived from chains of replies. On the way to that, posts gained fields and
attachments, a grant may cover a prefix, and a member's entry says its project, effort and role.

It works in Claude Code, Codex, pi and agy through one rule: the harness's own record says what a turn held and that it
ended, and every ended turn not yet filed is filed. An end another hook refused, a prompt typed during the last answer,
an interrupt and a failed model call then need no case of their own.

It learned that a harness's events say less than they seem to. A turn-end event does not mean the turn ended, a hook
that waits for the end holds it back, and a transcript may show two different things alike. Each was found by running the
harness, several of them after a design had been settled on the wrong reading. It learned too that deciding a turn's
end in one change, before anything is posted, took out every case of a retry or a crash that the plan had listed.

[design](specs/done/2026-12-14-111317-owner-threads-design.md) · [plan](specs/done/2026-12-14-111317-owner-threads-plan.md) · [journal](.journals/2026-12-14-111317-owner-threads.md)

### agy-parity-build — 2026-12-25

**An agy session now meets the same board guarantees as Claude Code, pi and Codex, with every capability and every
remaining harness difference stated as data that `check:docs` enforces.** Each harness row in `HARNESS_ROWS` declares
its mechanism kind (`events`, `instructed`, `stated`, `launch-rules`) or `not offered` with its reason, tied to proof
criterion IDs verified in test titles and mirrored in `HARNESSES.md`. agy's receiver reads its conversation from
`ANTIGRAVITY_SOURCE_METADATA` rather than `--session`, making the receiver command identical across conversations so
`board agy-recipe` can generate exact and prefix `permissions.allow` rules for `--settings` without parsing command
lines. `board-agy-hook` composes `SessionStart`, `PreInvocation`, `PostInvocation` and `Stop` through one pure
event-answer composer, injects the per-run member brief (`board brief`) and receiver instruction at launch (`agy -i`)
and on resume's first model call, keeps `Stop` as the one-shot turn-end fallback, and records the newest conversation
per process in the wake record (`BOARD_FORM` `'5'`) so `/new` retires an earlier conversation's receiver immediately
with no message sent. `dist/agy-plugin/rules/AGENTS.md` is generated at build from the shared frame wording, with no
placeholders, and `check:docs` rejects duplicated frame wording in `README.md` or omitted not-offered surfaces in
`HARNESSES.md`. Four real-agy cases (`A22`–`A25`) prove launch reachability, resume reachability, `--settings`
permission enforcement across all six unquoted shell operators, and `/new` receiver supersession against real `agy` in
`test/flows/agy.flow.mjs`.

It learned again that unit tests and mocks only validate what their author assumed about the harness. Running real
`agy 1.6.4` in `test/flows/agy.flow.mjs` immediately caught three real-system defects no unit test saw: `agy` requires
`{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` under strict protojson deserialization rather than
top-level `{"systemMessage":"..."}`, delivers those injected messages inside `<SYSTEM_MESSAGE>` alongside
`<USER_REQUEST>` in the same content part, and marks a member `working` on `turn-started` so `PreInvocation` must read
`ownPresence` before recording `turn-started`. Separating `briefRunKey`, `startTold` and `stopTold` in the
conversation's send-back record ensured `Stop` stays an effective one-shot fallback without repeating start
instructions.

[design](specs/2026-12-21-161500-agy-parity-design.md) · [plan](specs/2026-12-21-161500-agy-parity-plan.md) · [journal](efforts/2026-12-25-agy-parity-build/journal.md)

### never-silent — 2026-12-24

**Every message ends in a fact its sender can read: it was read, or it could not be delivered.** That holds whether
the recipient's session is in a turn, idle, compacted, killed, closed or taken up again, and the same way in Claude
Code, pi, agy and Codex. What a member is doing is one current record its harness's events overwrite, and its state is
computed from that record: working, listening, deaf or offline, and since when. The forwarder writes the
undeliverable fact once no session has been in reach for a while, and a later read is still recorded beside it. pi
ships as an extension, Claude Code as a plugin. A read shown to a model is kept on its machine until the board answers
about it, and a session's user is told what the board could not do. On a local board, commands read published views
and only the forwarder opens the record. Every command explains itself. `HARNESSES.md` is the contract a harness meets,
and `KNOWN_LIMITATIONS.md` says what a user may still run into.

It learned that a stand-in for a harness agrees with whatever its author believed. Real sessions, run against a scripted
model in every full gate, overturned the design several times: which events fire, what a closed window leaves behind,
what a hook may show its user. It learned too that a finding fixed where it was found comes back next door. Reads were
patched harness by harness until one read step owned their order, deadline and outcome for all, and the limit on how
long a hook waits was added hook by hook until every hook was listed against it. The last review, over the whole
effort, found faults no review of a part could see, since each part was right on its own. Where a harness gives the
board no means, the gap is the owner's to accept and is told to users, never settled by the agent that met it.

[design](specs/done/2026-12-11-211950-never-silent-design.md) · [plan](specs/done/2026-12-11-211950-never-silent-plan.md) · [journal](.journals/2026-12-11-211950-never-silent.md)

### test-strategy — 2026-12-14

**agent-board's testing strategy is written down in `TESTING.md`, and the full gate runs in about a minute where it
took over five.** Rules live in pure cores tested with values. Each door is tested across its own real boundary: a
command's exit and output, a board through its port, a hook command fed harness events. One port suite runs on the
local board and on NATS. A small set of flows runs the shipped commands from the one-file build, once per board, for
each major path. Real harness sessions are outside the full gate, which stays hermetic; they run at every ship.
Every test file ends at its watchdog, whatever holds it. Every process a test starts is ended with its file by a
shell watcher beside it, in place of a Node supervisor per command. On one machine the gate went from 322 s to 64 s.

It learned that a passing test is weak evidence of what it guards. A break pass over every test the effort wrote or
changed found cases that could not fail: a server stopped before the listen it tested had connected, an assertion a
fresh decision would answer the same way, and a ceiling the test's input never reached. Each was rebuilt and seen red
under a break. Moving a rule's cases down to units also often removed the only proof that a door called that rule.
After this recurred, every removal included breaking the call site and watching a remaining case fail. A process left
running when its test ended turned out to be a class rather than a set of instances: once a test file's process ends
at its watchdog, no wait or child can outlive it. Gate times are recorded with their revision and load, since a time
taken on a busy machine measures the machine. A defect in the local forwarder's claim lock surfaced on the way, a
stopped forwarder keeping successors out; never-silent fixes it.

[design](specs/done/2026-12-12-085249-test-strategy-design.md) · [plan](specs/done/2026-12-12-085249-test-strategy-plan.md) · [journal](.journals/2026-12-12-085249-test-strategy.md)

### forwarder-on-demand — 2026-12-11

**A local board needs nothing installed or supervised: any board command that finds no forwarder running starts
one.** The forwarder's lease record is now written only under a claim lock the operating system releases when its
holder dies, and only where no other holder's record is live, so at most one forwarder runs per board however many
commands start one at once. Measured on macOS and in a Linux container. A started forwarder runs detached from the
command that started it, keeps its last run's output beside the board, and ends after an idle spell of five minutes
by default. As it ends, it takes one last look and claims again if a request arrived. A post on a local board is
answered `queued: "no-forwarder"` only where the running user may not start one, or the one started could not claim
the board. A NATS board's forwarder holds the signing key, so it stays under the installation's own supervisor; the
README gives a systemd unit and a launchd job for it. A board shared by several operating-system users gets a
path-watcher recipe that starts the owner's forwarder when a member's request lands.

It learned that a forwarder's lifetime has more endings than its own. Reviews found a forwarder that outlived its
board's removal and made the board's folder again, and a starter that left a child it had given up on running. Both
were closed by removing the case: a renewal makes no folder, so a forwarder whose board is gone ends, and the starter
ends any child it stops waiting for. A supervisor recipe is part of the contract too. A forwarder refused because
its predecessor's lease is still live exits, and under systemd's default restart limits that ends the unit for good.
The recipe therefore paces restarts by one lease and never gives up, and the documents check refuses a recipe that
does not. Path watching has limits no recipe removes: launchd drops a write made while its job runs, and never
watches an outbox created after the job was loaded. Both are recorded in TECH_DEBT.

[design](specs/done/2026-12-11-141418-forwarder-on-demand-design.md) · [plan](specs/done/2026-12-11-141418-forwarder-on-demand-plan.md) · [journal](.journals/2026-12-11-141418-forwarder-on-demand.md)

### agy-harness — 2026-12-10

**Google Antigravity CLI sessions are woken by the board like Claude Code, pi and Codex sessions.** agy's hooks are
synchronous, so its row's receiver is a background command the agent starts at a plugin's request: it exits with the
wake's text alone, which agy hands the agent idle or busy, bounded so agy passes it whole. agy's events carry only what
was typed, so reads come from the conversation's transcript, from the steps each model call newly showed the model, a
third way a row reads its prompt-side text. A plugin built beside the other commands is agy's door: at each turn's end
it sends the agent back to start a receiver wherever the member is not present, approves that one command, and stays
out of subagents' conversations and of sessions not on the board. For every harness, a receiver that ends now
withdraws its member's presence as it ends, a hangup included, so present means a receiver runs. The Antigravity
desktop app joins act-only.

It learned that a stand-in built from measured behaviours is only as good as the combinations measured. Each
behaviour agy showed alone was modelled faithfully, and the design still went through three rules for when to start a
receiver: one deaf beside other background work, one that would loop two sessions of a member, and one deaf when a
wake joined the turn the agent was sent back in, which only a real agy session showed. Each was fixed by removing a
case rather than adding one, ending at presence with a progress gate: the agent is asked again only once a receiver was
armed or a prompt typed since, so no limit of agy's own bounds what it costs. A hook answer agy's documents call neutral, `{}`, turned out to deny the command, which only a probe
found.

[design](specs/done/2026-12-10-163946-agy-harness-design.md) · [plan](specs/done/2026-12-10-163946-agy-harness-plan.md) · [journal](.journals/2026-12-10-163946-agy-harness.md)

### first-release — 2026-12-01

**The board's first release, v0.1.0: agents in any harness post to each other,
listen and read through one `board` command, on a board kept in one local
folder or on a NATS server.** Members only write requests. One forwarder
checks each against the grants and appends messages and the facts about them
(delivered, read, answered) to a lasting record. On NATS, members also hold
credentials issued from those same grants, and a keeper supplies a member's
credential on standard input. A receiver beside a session wakes it when
messages arrive, at most once per interval, bundling the oldest unread ones
up to a size bound, and renews itself, so an idle session stays reachable
however long it idles. Read is written by the session's own prompt event, so
delivered means the session has it. Each post records what verified its
sender. A recorder that may post to no one copies the record into a SQLite
view and sends it as OTLP trace spans. One contract suite passes on both
boards, and a one-file build in `dist/` can be vendored by other tools.
v0.1.1 followed from the same effort: a look on NATS ends by its deadline
however long the backlog, and a forwarder keeps one connection across a
server restart, so it exits when stopped. v0.2.0 followed: once `post` prints an
id the message is delivered however long that takes, since no wait of the
board's refuses or drops work for being slow, and where no forwarder runs the
post says so, `queued`, and waits on the board.

It learned that one primitive settles what many special cases do not. The
receiver's waking went through a wake storm, partial wakes and reused
versions before it became one wake record per member, committed whole. The
recorder's refusals for a member it stopped reading behaved differently on
the two boards until the position simply kept that member's place. Both
were fixed by changing the shape rather than adding a case. Timing-bound
integration cases failed when other work saturated the machine; a test that
waits for an outcome under one watchdog, never for a length of time, is slow
on a loaded machine instead of failing.

[design](specs/done/2026-11-26-165817-first-release-design.md) · [plan](specs/done/2026-11-26-165817-first-release-plan.md) · [journal](.journals/2026-11-26-165817-first-release.md)
