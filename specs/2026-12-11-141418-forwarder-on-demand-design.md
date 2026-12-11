# The forwarder starts on demand

## 1. The problem

On either board the forwarder is the one writer of the record: it moves each member's requests onto the board. Today
somebody must start it by hand, `board forward --watch 200`, and keep it running. A post made while none runs is
answered `{ "id", "queued": "no-forwarder" }`, delivered only once someone starts one. For a local board, which is
meant to need nothing installed, that is the step people miss, and the board looks broken.

The owner ruled (first-release journal, 2026-12-01): the local board starts its forwarder on demand. Any board command
that finds none running starts one, a lock keeps it to one per board, and it ends after an idle spell. A NATS board's
forwarder holds the account's signing key, which members must never see, so the installation keeps running it under
a supervisor of its own, and the README shows how. The package installs no login service.

**Success:** on a local board whose folder is the running user's, a post is never answered `queued: "no-forwarder"`
while a forwarder can be started, and nobody runs `board forward` by hand.

**Non-goals.** Starting a NATS forwarder from a member's command. A login service, launch agent or unit installed by
the package. Changing what a waiting post, read or answer means: the submission core and its outcomes stay as they
are.

**Anti-goals.** A command that leaves a forwarder process behind that does not end. Two forwarders deciding requests
side by side as the normal case. A post that answers `queued` because its forwarder chose to end at the moment it was
written.

## 2. The primitive: the forwarder's lease, claimed under one lock

A forwarder's lease already says whether a board has a forwarder: one record per forwarder in the board folder's
`forwarders` folder, live until its expiry, renewed as the forwarder's passes progress. Every member reads it. This
effort keeps the lease as the one answer to "is a forwarder live" and adds one rule for writing it:

> **Every write of a forwarder's lease record, its claim and each renewal, is made while holding the board's claim
> lock, and only where no other holder's record is live.**

The claim lock is an operating-system lock, held for the length of one claim or renewal and released by the
operating system when its holder dies. So there is no stale lock to break, and a claim is a compare-and-set over the
lease records: two forwarders that start at once cannot both claim, and a forwarder that resumes after a hang, finding
a successor's live record, stops instead of renewing. (Measured: §6.)

Everything else is built on that rule: starting a forwarder is "spawn one and let the claim decide", and ending one is
"release the lease".

## 3. The parts

| Part | Does | Refuses or leaves alone |
| --- | --- | --- |
| **Claim lock** | Gives one process at a time the right to write lease records on one board. | Nothing is queued behind it: a claimant that finds it held tries again shortly or steps aside. |
| **Lease** (changed) | `take` and `renew` write the holder's record under the claim lock, only while no other holder's record is live, and remove lapsed records. `release` removes the holder's own. | `take` refuses `forwarder-running`, as today. `renew` that finds another holder live ends the run. |
| **Idle spell** (new) | A forwarder run with an idle length ends, releasing its lease, once its passes have taken no request for a decision for that long. | A forwarder run without it never ends by itself, as `board forward --watch` does today. |
| **Starter** (new) | `ensure(board)`: where no forwarder is live and the running user may start one, spawns a forwarder detached from the command, and resolves once a forwarder's lease is live or the spawned one has ended. | Starts nothing on a NATS board, nothing where a lease is live, and nothing where the running user does not own the board folder. |
| **Local door** (changed) | Every local-board command calls `ensure` when it opens the board. A submission's `forwarderLive` becomes "live, or started now", so a forwarder that ended its idle spell just after a request was written is started again before the post answers. | NATS doors are unchanged. |
| **README** | The local recipe drops "run the forwarder". The NATS setup shows keeping the forwarder under a supervisor, with the signing key on its standard input from a file the installation keeps, as a systemd unit and a launchd job. | |

### Who may start one

A local board's record and `forwarders` folder are writable by the board folder's owner alone (`modeOf`). So a
command starts a forwarder only where its user owns the board folder, or where the folder does not exist yet and its
own user will make it. On a board whose members run as several operating-system users, a command of a user other
than the owner starts nothing, and its post is answered `queued: "no-forwarder"` unless the owner's forwarder runs.

For such a board the README's recipe starts the owner's forwarder when a request lands, rather than keeping one
always running: a systemd `.path` unit and a launchd job with `WatchPaths`, each watching the members' request
folders (their outboxes, one line per member) and running `board forward` with the idle length, so it ends after its
idle spell. A member's post that lands while no forwarder runs answers `queued`, and the forwarder its write starts
delivers it.

A path watcher does not start a job that is already running, and launchd drops the event rather than starting the
job again once it ends (§6). So a forwarder ending its idle spell releases its lease and then looks at the outboxes
once more, claiming again and carrying on where that look takes a request. A request written between that last look
and the process's exit waits for the next request write to a watched outbox. That residual is recorded in
`TECH_DEBT.md`, to revisit if a post is seen waiting for it.

### What "idle" counts

A pass is idle where it took no request for a decision. A request nobody waits on that would only wait is not taken
(`whatToTake`), so it does not keep a forwarder alive, and a request someone waits on is always taken. A pass that
could not look, because a reader holds the record, is not idle either, so a post waiting behind a held record keeps
its forwarder. The idle length is a new lease, `idle`, "a board in use from one that is not", default 300,000 ms, set
like the others under `leases`: it is the length the starter gives a forwarder it starts, and `board forward --idle
<ms>` gives a hand-run one its own.

### What `queued: "no-forwarder"` means afterwards

The submission core does not change. On a local board, `no-forwarder` now means a forwarder could not be had: the
running user may not start one, or the one started ended without its lease becoming live (its folder unwritable, it
crashed). On NATS it means what it means today.

### The started forwarder

It is `board forward` with a watch interval and the idle length, run from the `board` entry beside the running
command, whether that is `bin/` in a checkout, a linked install or the one-file build in `dist/`. It is detached from
the command that started it, in a session of its own, so it outlives that command and the harness hook or terminal
that ran it. Its output, the grants faults a person must act on and why it stopped, goes to a file in the board folder
holding the latest run's, bounded in size; a claimant that loses the claim never overwrites the winner's.

`board forward` run by hand works as today and may also be given the idle length. A supervised forwarder and the
started ones share the claim: whichever holds a live lease forwards, and a supervised one refused `forwarder-running`
is restarted by its supervisor, which waits at least one forwarder lease between starts and never gives up.

### Calls settled in planning

- **The claim lock and the idle spell are the local board's.** A NATS forwarder is started only by its supervisor, so
  simultaneous starts are not its normal case; its lease is unchanged, its existing check-then-write left as the
  given-id records make it harmless. A renewal that finds another holder live ends the run through the local store's
  `renew`, not through the shared run loop.
- **Idle ending is asked for, never inherited.** `board forward --idle <ms>` asks for it; without the flag a forwarder
  never ends by itself. The starter passes the board's `leases.idle`, so the lease sets what a started forwarder uses,
  and a supervised forwarder, run without the flag, cannot end idle by accident.
- **A local forwarder waiting on a record another connection holds keeps its lease.** Today it lets the lease lapse,
  so waiting posts answer `queued`. With the starter, a lapse would start a successor that waits on the same record,
  and the two would churn. A reader holding the record is not a hung forwarder, so the lease is renewed while the
  forwarder waits on it, and waiting posts keep waiting, as a post does "with no time limit while a forwarder runs".
  A forwarder hung in its own work still lets the lease lapse. NATS keeps its rule for a server that is not there.
- **One version per board.** The lease record may gain fields, such as its holder's process id. Commands and
  forwarders of different versions do not share a board, as builds before v0.1.0 already do not; the README says to
  stop a supervised forwarder when upgrading, and a started one ends by itself.
- **A started forwarder runs under its starter's configuration.** Only the board folder's owner starts one, so it is
  that user's configuration: the child inherits the starter's environment, `BOARD_CONFIG` included.

## 4. Acceptance criteria

Each is an integration case against real processes on a real board folder unless it says otherwise. The plan maps
them to tasks; setup, invocation and baseline are recorded there and in the journal as each is built.

- **F1 — A post with nothing running is delivered.** On a fresh local board with no forwarder, `board post` answers
  `{ id, thread }` and the message is held. Baseline: today it answers `queued: "no-forwarder"`.
- **F2 — Any board command starts one.** On a board holding a queued request and no live lease, `board present`
  (which writes nothing) leaves a live lease, and the queued post becomes delivered.
- **F3 — One per board.** Many commands started at once on a board with no forwarder leave exactly one live lease, and
  one forwarder process running. Unit level as well: two claims under the lock, interleaved at every step, leave one
  holder.
- **F4 — No stale lock.** A forwarder killed with SIGKILL while it holds the claim lock does not stop the next claim
  once its lease lapses.
- **F5 — A forwarder that resumes after a successor took over stops.** At unit level: a renewal that finds another
  holder's record live ends the run with its lease released.
- **F6 — It ends after an idle spell.** With `leases.idle` set short, a started forwarder releases its lease and its
  process ends once no request has been taken for that long; one whose record a reader holds does not, and an
  acknowledgement nobody waits on does not keep it running.
- **F7 — Ending idle never strands a post.** A post whose request is written as its forwarder ends idle is delivered,
  by a forwarder started again, and is not answered `queued`.
- **F8 — It outlives what started it.** A forwarder started by a `board-receive` run as a stand-in harness's hook keeps
  running after the hook's process group is killed.
- **F9 — No start where none may be had.** A command whose user cannot write the board's `forwarders` folder answers
  its post `queued: "no-forwarder"` and leaves no forwarder process behind; a NATS member's command starts nothing.
- **F10 — The one-file build starts one too.** F1 passes with `BOARD_COMMANDS_FROM=dist`, from a `dist` copy with
  nothing beside it.
- **F11 — The README's recipes hold.** `check:docs` passes on the local recipe without a forward step and on the
  supervisor examples, and a supervisor example's command line is one `board --help` gives.

- **F12 — The claim lock holds on Linux.** The claim cases of F3 and F4, against the built claim, run inside a Linux
  container (`node:24-slim`) on the container's own file system, and their result is recorded in the journal, as §6
  records the probe.
- **F13 — A request write starts a path-watched forwarder.** On macOS, the README's launchd job, loaded as written
  with a real board folder and its member outboxes, starts a forwarder when a member's `board post` writes its request,
  the post is delivered, and the forwarder ends after its idle spell. A post made after it ended starts it again. The
  systemd unit is checked by `check:docs` only, and the journal records it as not observed unless a Linux machine with
  systemd is at hand.
- **F14 — The last look.** At unit level: a request taken in the look after an idle forwarder released its lease is
  decided, by that forwarder claiming again or by another holding the lease.

## 5. What is left to the builder

- The claim lock's mechanism. The candidate measured in §6 is a SQLite write transaction (`BEGIN IMMEDIATE`) on a
  file in the `forwarders` folder; anything with the same two properties (held by one process, released when it dies)
  will do.
- How the starter learns the spawned forwarder's outcome: a live lease, or the child's exit.
- The output file's name and bound.
- How tests end the forwarders their commands start, since a detached forwarder escapes the test supervisor
  (`TESTING.md`): every case must leave no forwarder running. Candidate to test: the lease record carries its holder's
  process id, and a board fixture's teardown signals it.
- How the existing local cases that build a board with no forwarder, to queue a request, now get one: by a real cause
  of "no forwarder could be had" (F9's), never by a switch only tests set.

## 6. The facts the design rests on

- **The claim lock (measured 2026-12-11, Node 24.8.0, macOS).** Process A opens a SQLite file with `node:sqlite` and
  holds `BEGIN IMMEDIATE`. Process B's `BEGIN IMMEDIATE` on the same file, with timeout 0, is refused `database is
  locked`. A is killed with SIGKILL; process C's `BEGIN IMMEDIATE` succeeds at once. The same probe inside a Linux
  container (`node:24-slim`, Linux 7.0.14-linuxkit, Node 24.24.0, the container's own file system) gave the same
  three results. F12 repeats it against the built claim.
- **launchd's `WatchPaths` (measured 2026-12-11, macOS).** A user job watching a folder, whose run lasts 6 s, was
  started by a file written into the folder. A second file written 2 s into that run did not start it again after it
  ended; only a third file, written after it ended, did. An event that arrives while the job runs is dropped.
- **Ownership.** `modeOf` makes the board folder and `forwarders` 0755, so only their owner writes the record or a
  lease.
- **The current race.** `takeForwarderRecord` reads the lease records, then writes its own, with nothing between; two
  forwarders that start together both run.
