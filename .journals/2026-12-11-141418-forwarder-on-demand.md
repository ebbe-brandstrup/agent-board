# forwarder-on-demand

Goal: ROADMAP.md's "The forwarder starts on demand". On a local board any board command that finds no forwarder
running starts one, a lock keeps it to one per board, and it ends after an idle spell, so a post on a local board is
never answered `queued: "no-forwarder"`. A NATS board's forwarder stays under the installation's own supervisor, and
the README shows how. The owner's ruling behind it is in the first-release journal, 2026-12-01: "the local board
starts its forwarder on demand … The package installs no login service."

## 2026-12-11 — Planning: what the code does today

- A forwarder's liveness is a lease: one record file per forwarder in the board folder's `forwarders` folder, renewed
  by progress (`runForwarding`), and the board has a forwarder while any is live. A waiting `post` or `read` answers
  `queued: "no-forwarder"` the moment none is live (`nextStep` in `submission.mjs`).
- `takeForwarderRecord` reads the records, refuses while one is live, then writes its own. Two forwarders that start
  at once both run; the comment calls that harmless because records are keyed by given ids. That was tolerable when a
  person started the forwarder by hand. When every command may start one, simultaneous starts are the normal case, so
  the claim needs to be a real commit boundary.
- The board folder and `forwarders` are mode 0755, writable only by their owner. On a board whose members run as
  several operating-system users, only the board folder's owner can write the record, so only that user's commands
  can start a forwarder.

## 2026-12-11 — The lock is an OS lock held through a SQLite write transaction

Measured with `node:sqlite` on Node 24.8.0, macOS: a second process's `BEGIN IMMEDIATE` on the same file is refused
`database is locked` (timeout 0) while the first holds it, and after the holder is killed with SIGKILL a third process
takes it at once. So the lock is released by the operating system when its holder dies, and there is no stale lock to
break. That removes the race every file-based lock has: two claimants that both judge a lock stale.

**Decision.** The lease records stay as the one source of "a forwarder is live" that every member reads (a plain file
any user can read, already proven across users). Every write of a lease record, the claim and each renewal, happens
inside the claim lock, and writes only where no other holder's record is live. Rejected:

- Holding the lock for the forwarder's whole life. Exact and crash-safe, but a forwarder that hangs alive keeps it
  forever, and the lease's purpose, letting a successor take over from a forwarder that stopped making progress, is
  lost.
- Moving the lease itself into a SQLite row. One representation instead of two, but members of other users would
  read a database a crashed writer can leave with a hot journal they cannot roll back, where a file is either there
  or not.
- An exclusive-create lock file. Needs staleness breaking, which reintroduces the race.

Renewal checks under the lock too, so a forwarder that wakes from a hang after a successor took over finds the
successor's live record and stops, rather than both renewing.

## 2026-12-11 — Who starts a forwarder, and the multi-user board

A command starts a forwarder only where its user owns the board folder (or the folder does not exist yet, so its user
will make it). Elsewhere it cannot, since the record and `forwarders` are writable only by the owner. On a board
whose members run as several users, members other than the owner still meet `queued: "no-forwarder"` unless the
owner's forwarder runs. The README shows the owner keeping it under a supervisor, the same recipe as NATS without
the key. Recorded as a scope call for the captain: it matches the ruling's "a local board needs nothing installed"
for the common single-user board, and makes no promise the file system cannot keep for a shared one.

## 2026-12-11 — Where the start happens

Two places, one operation (`ensure`): when a local-board command opens the board, and inside a submission's wait at
the point where it would answer `queued` because no forwarder is live. The second closes the race of a forwarder that
ends its idle spell just after a post wrote its request. `queued: "no-forwarder"` then means "no forwarder could be
had", which on a local board is a forwarder that could not start. The submission core does not change: the local
door's `forwarderLive` becomes "live, or started now".

The idle spell is a new lease, `idle`, default 5 minutes: consecutive passes that took no request for a decision.
Counting passes that took nothing, rather than passes that changed nothing, keeps a forwarder alive while a deferred
request someone waits on is pending.

## 2026-12-11 — The builder check's questions, settled as calls

A fresh reader of the design raised five questions. Each is answerable from the code and the ruling, so each is
settled in the design's "Calls settled in planning" rather than taken to the captain:

- The lock and idle spell are local only. NATS has the same check-then-write race, but only a supervisor starts its
  forwarder, so simultaneous starts are not its normal case.
- Idle ending is asked for with `--idle <ms>`, never inherited from a lease that always has a value, so a supervised
  forwarder cannot end idle by accident.
- **A behaviour change worth the captain's eye:** a local forwarder waiting on a record a reader holds keeps its
  lease. Today it lets the lease lapse on purpose, so waiting posts answer `queued`. With the starter that lapse
  would start a successor that blocks on the same record, then the first resumes and stops: churn, and briefly two
  forwarders. A reader holding the record is not a hung forwarder, so the waiting post keeps waiting.
- One version per board; a started forwarder runs under its starter's configuration, which is the board owner's,
  since only the owner can start one.

## 2026-12-11 — Captain's approval, with two amendments

The captain approved the design and plan at `a5e2764`, with two amendments, then build.

- **Linux.** The claim lock is measured inside a Linux container. The probe already ran in `node:24-slim` (Linux
  7.0.14-linuxkit, Node 24.24.0, the container's own file system): the second claimant was refused `database is
  locked`, and after SIGKILL the next one took the lock at once. F12 repeats the measurement against the built claim.
- **Multi-user boards: start on a request, not always running.** The README's recipe for a board whose members run as
  several users becomes a systemd `.path` unit and a launchd `WatchPaths` job on the members' outboxes, running
  `board forward --idle`.

**Surprise, measured before designing the recipe.** launchd drops a `WatchPaths` event that arrives while the job
runs: a file written 2 s into a 6 s run did not start the job again after it ended. So a path-started forwarder that
ends idle could leave a request written in its last moments waiting. Options weighed:

- `QueueDirectories` / systemd `DirectoryNotEmpty`, which re-start while a folder is non-empty. Rejected: outboxes
  hold acknowledgements and decided requests until the member's own next command tidies them, and the forwarder's
  user cannot remove them, so the job would restart every idle spell, indefinitely.
- **Chosen:** a forwarder ending idle releases its lease and looks once more, claiming again where that look takes a
  request. The window shrinks to the instant between that look and the process's exit. A post caught in it answers
  `queued` and is delivered on the next request write. Closing that last instant needs the watcher to re-check after
  the job ends, which neither launchd nor systemd's `PathChanged` does, so it is recorded in `TECH_DEBT.md`.

## 2026-12-11 — Implementation starts; the agy plugin folder has no `board` beside its receiver

Merged `main` (`cb85394`, agy-harness) before building; the branch's base for the final review is `625d6dd`, with
that merge on top. The baseline quick gate passed.

agy-harness ships `dist/agy-plugin/` holding `board-receive.mjs` and `board-agy-hook.mjs` and no `board.mjs`, so the
starter's rule, spawn the `board` entry beside the running command, has no target there. **Auto-resolved:** the build
puts `board.mjs` into every folder it writes a command into, and the build check refuses a folder holding a command
without it. Rejected: a hidden mode in every entry that turns it into a forwarder (a second, undocumented door into
the same process), and letting those commands start nothing (the hook marks reads, which need a forwarder).

## 2026-12-11 — B1 landed: the claim lock, the held record, the idle spell

- The lock is SQLite `BEGIN IMMEDIATE` on `forwarders/claim.lock`, timeout 0, retried on the injected clock. F12: the
  claim cases ran inside `node:24-slim` (Linux 7.0.14-linuxkit, Node 24.24.0) on the container's own file system,
  9 of 9 passing, including the SIGKILL case.
- **Auto-resolved, user-visible but settled by the design:** `board forward --idle` on a NATS board is refused
  `bad-invocation`, as the local forwarder refuses `--grants`. The design's call is that the idle spell is the local
  board's.
- **Surprise:** no request is ever taken and then deferred today. `whatToTake` defers only acknowledgements, which
  nobody waits on. So "a waiting post keeps its forwarder" holds through the held-record rule (a pass that could not
  look is not quiet), not through deferred requests. The design's wording in "What idle counts" is still true and
  stays.
- Four integration cases in `local-record.integration.mjs` asserted the old rule: two forwarders both live after a
  pause, and a held record answering `queued`. They were replaced by cases on the new rule: the resumed forwarder
  ends, and a held record keeps the lease while the post waits.

## 2026-12-11 — B1's reviews, fixed; F12 re-measured

Two reviewers read B1. Every finding was fixed, with two exceptions. The plan's ticks were the orchestrator's own,
not the builder's. F6's "a post waiting on a deferred decision" named a case today's code never produces, so the design
was corrected (`01afe74`): a held record keeps the forwarder, and an acknowledgement nobody waits on does not.

**F12, against the fixed claim:** `docker run node:24-slim`, the repository copied to the container's own file system,
`node --test test/forwarder-record.test.mjs`: Linux 7.0.14-linuxkit, Node 24.24.0, 10 tests, 10 pass, 0 fail. These
include eight claims at once leaving one holder and a SIGKILLed lock holder not blocking the next claim.

A visible change came with the signal fix: a SIGTERM that reaches `board forward` while it waits for the claim lock at
start now prints `{ "stopped" }` alone, where it was a `board-failed` refusal before. That matches the command's help,
"{stopped} once SIGTERM … stops it".

## 2026-12-11 — B2 landed: the starter; three rulings on its concerns

The starter (`src/local/forwarder-starter.mjs`, `forwarder-launch.mjs`) spawns `board forward --watch 200 --idle
<leases.idle>` from the `board.mjs` beside the running command's real path, detached, its output in the board
folder's `forwarder.log`. A losing claimant's output is discarded by a temp-and-rename. Every port operation of a
local board ensures first (a wrapper in `open-board.mjs`), as does the submission door's liveness. The lease record
carries the holder's process id, which is how test fixtures end what a command started. The test factory gets "no
forwarder can be had" from a real cause: its `forwarders` folder is mode 0555 until a case allows forwarders.
Landing it on B1's fixes conflicted only in a doc comment and in two tests added at the same place. The full gate
passed with both.

Rulings on the builder's concerns:

- **No environment-variable handshake.** The builder bounded the output with `BOARD_FORWARDER_OUTPUT_LIMIT`, read by
  the child, and a cut-back. That is a second, undocumented door into `board forward`. **Ruled:** a forwarder run
  with `--idle` prints its start, its grants faults and its stop, and no per-pass lines. A forwarder with an idle
  length is one nobody watches, so pass lines were only for a terminal. The faults line is printed only on a change,
  so the file is bounded by construction, and the variable and the cut-back go.
- **The starter's wait is bounded by one forwarder lease.** A child that neither claims nor exits would hold the
  command for ever. A lease is the board's own measure of a forwarder that is not making progress, so after one
  lease with no claim, the starter answers that no forwarder could be had.
- **The child's standard error reaches the output file**, pinned by a case, since a forwarder that crashes before
  printing is otherwise unexplained.

A pre-existing flake was seen: the contract case "after a wake, with another background command running, the next
message still wakes the session" (A17, agy) fails about one run in four alone, on the base commit too. It is outside
this effort's path; recorded in `TODOS.md` with the evidence.

## 2026-12-11 — B2's reviews: three causes, not a list of findings

Two reviewers read the starter. Their findings grouped by mechanism, so the fix brief asks for causes removed:

- **The starter had two owners.** A wrapper in `open-board.mjs` ensured once per process before every port operation,
  keeping a rejected attempt for good, while the adapter's liveness look asked again each time, with a `??` fallback
  that only tests reached. The record reads never asked at all. One owner: the local board always has its starter,
  and every place that asks whether a forwarder is live, in order to wait, asks it.
- **Hidden inputs and test-only seams.** The running entry was read from `process.argv` inside the core, a `launch`
  seam existed only so tests could see nothing launched, and `ensure` could reject on a file error its contract does
  not allow. The door supplies the entry, the seam goes, and any failure to start answers "none could be had".
- **Tests read lease records where the criteria speak of processes.** A forwarder that loses the claim or fails to
  start never writes a record, so "one forwarder process" and "leaves none running" could not see a lingering one, and
  teardown signalled pids from records that outlive their process. The candidate given: start the forwarder in the
  board folder as its working directory, and find a board's forwarders by that.

The pattern behind the third cause also shaped B1's tests, one level down: the starter's reads were the natural thing
to assert, because they were what the code under test exposed. Criteria phrased as effects on processes need a way to
observe processes, and planning did not name one.

## 2026-12-11 — B3 landed: the README, the supervisor recipes, and F13 seen working on macOS

F13, the launchd `WatchPaths` job as the README writes it, run for real on macOS (paths substituted, `leases.idle`
3000, two members' outboxes watched):

- A second operating-system user was not available (`sudo -n` needs a password), so the request was written with the
  board's own outbox writer, as `board post` writes it, from a script, so that no posting command could start a
  forwarder itself. Delivery was read from `record.sqlite` directly for the same reason.
- A request in `run/b`'s outbox started the job within a second; the post was in the record; the forwarder ended after
  its idle length and its lease was gone. A later request in `run/a`'s outbox started it again and was delivered.
- **Surprise:** launchd never watches an outbox that did not exist when the job was loaded. Two requests into a newly
  made outbox started nothing; after loading again, the next write did. The README tells the owner to load the job
  again after a new member's first command; recorded in `TECH_DEBT.md`, since a member's outbox cannot be made for it.
- launchd's default 10 s throttle holds a restart within 10 s of the last start; immaterial at the 300,000 ms default.
- The systemd units could not be run here; `check:docs` reads their `ExecStart=` lines against `board --help`.

## 2026-12-11 — The starter's three causes removed; a forwarder outlives its board

The fix lane removed the three causes. The local board builds its own starter, and both places that wait on
liveness, the submission and the record reads, ask it. The running entry comes from the door, and the `launch` seam
is gone. A started forwarder runs in its board folder, and tests find a board's forwarders by that working folder,
not by lease records. The rulings are built: `--idle` prints no pass lines, the starter waits one lease, and standard
error reaches the output file.

The builder's working-folder change needed one more fix it found itself: a relative `BOARD_CONFIG` is resolved at
the door against the command's own folder, so the started forwarder, running elsewhere, finds the same board.

**Finding at the gate.** The full gate after landing failed only the agy case already in `TODOS.md`. But a forwarder
was left running, started from the agy plugin's copy of the build, its working folder a contract board whose folder
teardown had removed. The forwarder had made `forwarders/` again. Eight such remains exist in the temp folder from
today's runs, so this is a class, not one case:

- **Product:** a forwarder whose board folder is removed keeps renewing and makes its folders again, for up to the
  idle length. It should end.
- **Fixture:** a command still running at teardown can start a forwarder after the teardown's sweep.

**Not accepted:** the builder's call to leave a child the starter gave up on running, which lets hung children pile
up one per lease slice. The starter ends the child it gives up on.

## 2026-12-11 — A forwarder whose board is gone ends; the gate under load

The final fix lane closed the class found at the gate.

- A renewal makes no folder. A forwarder whose forwarders folder or own record is gone ends, refused `no-board`,
  instead of making the board again. Seen with a real process: removing the board folder ended `board forward` with
  that refusal, and the folder stayed gone.
- The starter ends, with SIGKILL, a child it gave up on. It treats only a failure to start as "none could be had";
  any other error is given to the command.
- The test factory's teardown removes the configuration, closes the folders to writes, then sweeps the board's
  processes until none is found, and only then removes the board. One path stays open: a stand-in session's hook
  that outlives its session could still make a board folder again after teardown. A forwarder it started could not
  claim, though, because the configuration is gone. Closing it needs the contract sessions to end their hooks'
  process groups.

**The gate under load.** The lane's two full-gate runs and mine each failed one or two receiver cases, a different
one each time: A15 presence, A6 agy injected, and a NATS no-board wait. All ran at load averages of 30–40, with
other worktrees running gates. Every one passed when run alone; the A6 agy case passed twelve runs out of twelve
across both boards. After every run, no forwarder from this repository's tests was left running and no new
`board-contract-*` folder remained. The gate is re-run on a quieter machine before the branch is reported ready.

## 2026-12-11 — The final integrative review

Two read-only reviewers read `cb85394..9d42656`: one for the project's conventions, one for correctness.

**Correctness: the README's systemd unit gave up after one crash.** A forwarder started while its predecessor's
lease is still live is refused `forwarder-running` and exits 1. Under systemd's defaults (`RestartSec` 100 ms, five
starts in ten seconds) the unit fails for good within one forwarder lease, which breaks the design's promise that a
supervisor restarts a refused forwarder. The same applies to an owner who keeps a supervised forwarder on a
multi-user local board after a command-started one has taken the lease. Two ways to close it were weighed:

- **Make a forwarder run without `--idle` wait for the lease instead of exiting.** This would remove the case under
  every supervisor, but it changes `board forward`'s refusal, which a person running a second forwarder by mistake
  relies on.
- **State the pacing the refusal needs.** This keeps the refusal, so the recipe carries the pacing: `RestartSec` of
  at least one forwarder lease and `StartLimitIntervalSec=0`. launchd's `KeepAlive` already paces at ten seconds and
  never gives up. `check:docs` reads every supervisor recipe's command, and it is extended to refuse a recipe without
  the pacing, so the machine guards the recipe rather than the prose.

Chose the second: the refusal stays part of the contract, and the guard makes the pacing a checked property of the
recipe. The other correctness findings are fixed as well:

- Unreadable grants do not queue a post; it is refused `board-failed` first. The README and design wording was
  wrong, and that clause is dropped.
- "Stop any forwarder you run" before upgrading, not only a supervised one.
- F7 gets an integration case.
- `afterOpening`'s memo must not keep a rejection.

**Conventions.** The document items are fixed directly:

- The README states behaviour and leaves measurements to TECH_DEBT.
- The watcher job is named `start-on-request`.
- The TODOS entry no longer points at history.

Item 2, that `--idle` also means no pass lines, is pushed back: it is the ruling recorded earlier. The code items go
to one fix lane together with the correctness code items:

- the door member named for what it answers;
- each rule in its owner's contract;
- the dead `isForwarderLive` export removed;
- one owner for making the board folder;
- the `reads` value renamed;
- the core refusing `idle` without `watch`.

**Break passes.** The reviewer found no break pass in this journal. The lanes ran them and recorded them in their
reports (under `/tmp/fod-lanes/*-builder.md` and `*-fixer.md`, scratch). Each lane saw every new case fail before
its code, or broke it by hand and read the failure. The fix lane's report is summarised here when it lands.

**The load flakes again.** Rerun alone, the agy "session start" case passed six times out of six on both boards.

## 2026-12-11 — The review's code fixes land, with their break pass

The fix lane landed at `33440c3`. These are the choices it made beyond the brief:

- **Restart rules in `check:docs`.** The check requires a unit's `Restart=` to be `always` or `on-failure`, because
  without one a refused forwarder is never started again. It also refuses a launchd `ThrottleInterval` shorter than
  one lease.
- **Every systemd unit that runs a forwarder needs `StartLimitIntervalSec=0`.** That includes the start-on-request
  unit, which runs with `--idle`. Each path-triggered start is refused `forwarder-running` while another forwarder's
  lease is live, and systemd counts those starts against its default start limit. This follows systemd's
  documentation; no systemd host was available to observe it.
- **The `--idle`-without-`--watch` refusal is the core's own wording.** The code and exit status are unchanged.
- **The starter makes the whole board through `makeBoard`.**

**F7 is carried by a test-side wrapper entry.** The wrapper holds a forwarder at the moment it removes its own
record as it ends idle. A command run from the wrapper starts its forwarder from the wrapper too, by the product's
own rule that the `board` entry beside the running command is the one started. I accepted this: it is not a product
switch, and a wait on time would let the case pass without reaching that moment.

**The break pass.** The new cases were each seen red before their code:

- The core refusal of `idle` without `watch` failed with `Missing expected rejection`.
- The retry of a failed first ask failed with the kept `EACCES … scandir '…/forwarders'`.
- The path-triggered unit without `StartLimitIntervalSec` reported `[]`.

For the tests whose setup changed, each break was made by hand in a scratch worktree and reverted:

- **The door's `--idle` refusal:** removing the core refusal gave `[1,'board-failed',true]` where
  `[2,'bad-invocation',false]` was expected.
- **The forwarder-record row "forwarders folder not there":** replacing its guard with an `mkdir` gave
  `['forwarders']` where `[]` was expected.
- **The pacing rows:** each guard broken alone failed its own row:
  - start-limit check off: the row with no limit;
  - start limit read from any section: the `[Service]` row;
  - any start-limit value accepted;
  - `Restart` missing, or `on-abnormal` accepted;
  - systemd's default taken as 10 s;
  - comparison against a tenth of the lease;
  - an unreadable `RestartSec` read as 60 s;
  - minute units dropped;
  - each `KeepAlive` variant;
  - each `ThrottleInterval` variant;
  - `--idle` ignored;
  - any subcommand taken for a forwarder;
  - `--idle` units held to the restart rules.
- **The F7 case:** it stays green with only the last look broken, because the waiting post asks again and a new
  forwarder delivers. It also stays green with only the re-ask broken, because the last look delivers. It goes red,
  `queued: 'no-forwarder'`, only with both broken. So it guards F7's outcome, that a post is never stranded, and not
  which path delivered it.

**The gate.** On a calmer machine (load 5–15), the landed branch's full gate passed all 799 unit cases and every
integration suite. It failed only `check:docs`, on EFFORTS.md's links to the design and plan at `specs/done/` before
the move. The lane's own second gate failed only A17, the known flake, which passed alone.

## 2026-12-11 — Closing

**What shipped.** On a local board, any board command that finds no forwarder running starts one, detached, from
the `board` entry beside it. A claim lock that the operating system releases when its holder dies keeps it to one
per board; this was measured on macOS and in a Linux container. A started forwarder ends after an idle spell of five
minutes by default, with a last look before it goes. A renewal makes no folder, so a forwarder whose board is gone
ends.

A NATS board's forwarder stays under the installation's supervisor. The README gives a systemd unit and a launchd
job for it, both paced at one lease and never giving up, and `check:docs` refuses a recipe that is not. A board
whose members run as several operating-system users gets a start-on-request path-watcher recipe. Its launchd form
was observed starting a forwarder on a real request write. The range is `625d6dd..HEAD` on
`implement/forwarder-on-demand`.

**What went wrong getting there.**

- **The design missed lifetimes beyond the forwarder's own.**
  - A forwarder outlived its board's removal and remade the board folder, which leaked forwarders and folders during
    gate runs.
  - The starter abandoned children it had stopped waiting for.
  - A supervisor's restart limits ended a refused forwarder's unit for good.

  Each was found by review or by a gate leaving debris, not by the design's criteria. The design should have asked
  of each process who ends it, and what ends when the board, the starter or the supervisor goes away.
- **The first starter review found three structural causes:** two owners of starting, hidden inputs behind test
  seams, and tests that read records rather than processes. They were removed in one fix lane rather than patched
  one finding at a time.
- **Load cost runs and attention.** Full gates under load averages of 30–40 failed a different receiver case each
  time: A15, A6 agy, a NATS no-board wait, and A17. Every one passed alone. A quieter machine gave a clean run.
- **Evidence was left in scratch.** Lanes wrote break passes in scratch reports. Twice a reviewer could not find them
  in the record until they were summarised into the journal. A lane's handback should carry its break-pass lines
  into the journal directly.
- **Records ran ahead of the files they named.** The record commit linked `specs/done/` before the move, which left
  `check:docs` red for a commit. A record step should move the files and add the links in one commit.

**Decisions not already logged.** The integrative review's dispositions and the pacing guard are in the entries
above.

**Closure.** One closure pass, after the final reviews. It found the archive move, the T5 tick, this entry and the
README's lease wording for a clean stop. All are closed in this commit. No open item is left on the branch.

**Recorded for later.**

- TECH_DEBT: a request written in a path-started forwarder's last instant waits for the next write.
- TECH_DEBT: a launchd watcher does not see a member's outbox made after it was loaded.
- TODOS: the agy contract flake (A17), and `check:docs` refusing two supervisor forms it could accept.
- Not observed: the systemd units, because no systemd host was available. Their behaviour follows systemd's
  documentation.
