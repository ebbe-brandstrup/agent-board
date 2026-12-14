# test-strategy: design

agent-board's tests become three layers with one rule each, and its full gate becomes lean because each claim is
proven once, at the cheapest boundary that can show it. This document is for reading before the plan is approved: §1
is the overview, §3 the strategy as `TESTING.md` will state it, §4 the map from today's `test/` to that shape, with
what each move is measured to cost. The case-by-case map is in
[`2026-12-12-085249-test-strategy-map.md`](2026-12-12-085249-test-strategy-map.md). The journal is
[`.journals/2026-12-12-085249-test-strategy.md`](../../.journals/2026-12-12-085249-test-strategy.md).

## 1. Overview

**Today.** The full gate took **322 s** at `cb85394` (one-minute load 5 at its start, 24 at its end, 16 cores). Half
of it, 159 s by Node's own count, re-runs the four heaviest integration files against `dist/`. The integration tier
proves most rules through real processes on both boards: a reading of every case (the map) found that most cases
assert a rule a pure core already decides and its unit tests already cover, and that every contract case builds a
whole board, on NATS a whole `nats-server`. The receiver suites, the slowest files and the ones that fail under load,
wait real intervals, and one case measures a duration. The unit tier holds files that start processes, write files and
open sockets.

**The shape.**

| Layer | Proves | Boundary | Runs in |
| --- | --- | --- | --- |
| Unit | every rule: value in, value out, each core on its own | none: no process, file, socket or real time | quick gate |
| Door | each door's translation and wiring: a command's exits and JSON; each real board through its port (local, NATS), one suite of cases run on each; each hook command fed event JSON recorded from the real harness | its own real boundary, one door at a time | full gate |
| Flow | the sunshine path of each major flow, end to end, and the handling important enough to need one | the shipped commands, from `dist/`, against real boards, with `board-receive` run as a harness starts it | full gate |
| Harness | that each installed harness, the real one, works with the built doors: one case per event and scenario per harness | real sessions of `claude`, `pi`, `codex` and `agy` as installed | at every ship |

The harness layer is never-silent's to build, and runs at every ship, outside the full gate (§3.3). Nothing in any layer
stands in for a harness: a model of how a harness behaves proves only the model.

**What it does to the gate.** Measured costs each move removes are in §4. The target is a full gate of **90 s wall at
a one-minute load below 16 on 16 cores**, and a quick gate of 15 s, each recorded with its load and revision; the plan
measures after each step rather than predicting. The targets are aims, not acceptance criteria: the effort is done
when the structure is in place and its time is measured and recorded. A finished run that misses 90 s is reported to
the owner with its measured largest remaining cost, rather than met by trimming coverage, a concurrency trick or a
case budget. CI is unchanged: it runs the quick gate, `check:docs` and `check:dist` on every push, and the purity
lint rule holds on any platform since it reads imports only.

## 2. Approaches

1. **Pure cores, then real boundaries only (chosen).** Every rule moves into a pure core and is unit-tested with values,
   one core at a time. Nothing stands in for a board: each real board (local, NATS) is tested through its port by one
   suite run on each, each harness by real sessions of the installed version at every ship, and each major flow end to
   end per board type. A small flows suite is the only place commands meet end to end, and it is what runs against
   `dist/`.
2. **Pure cores over an in-memory board.** Grow the small in-memory board the receiver's tests use into a whole
   implementation of the port, held to the same port suite as the real boards, and test the cores over it. Rejected by
   the owner: it is a second board to build and keep in step with the real ones for as long as the port changes, and a
   core that needs a board to be tested has a rule still mixed with its effects. Taking the rules out of the effects
   removes the need for it.
3. **Keep the contract-suite shape, trimmed.** Delete the duplicate and rule cases from the command-driven contract
   suites, run the receiver suites on one board, share a server per file, replace the dist re-run with a smoke run.
   Less churn and a real saving, but rules stay proven through processes, so each new rule still costs a board and a
   process per case, and the load-sensitivity stays where the real waits are.
4. **Speed only.** Cap concurrency, share fixtures, raise the watchdog. Leaves every claim at the wrong tier and the
   gate growing with every rule. Rejected.

Approach 1 wins because it makes the expensive tier's size a function of the number of boards, harnesses and flows,
not of the number of rules, and it maintains no stand-in board. Its cost is in production code: where a rule is decided
inside a loop of board calls, as in the receiver, the decisions are taken out into pure functions and the loop is left
calling them.

## 3. The strategy, as `TESTING.md` states it

`TESTING.md` keeps the five sections below. It states its principles itself: the package is published and stands
alone, so it links nothing outside the repository. It loads whenever a test file is open.

### 3.1 Principles

- **A rule is proven once, at the lowest layer that can decide it.** A rule decides from values, so it is a pure core
  and its unit tests hand it values. A door is tested for its translation, never for a second copy of the rules. A flow
  is tested for its outcome, never for a rule's cases.
- **No stand-in for a board.** A core is tested with values, never over a fake board. Where a core seems to need a
  board to be tested, its rule is still mixed with its effects, and the fix is to take the rule out. No stand-in for a
  harness either: a harness is proven by its real installed version. The one stand-in kept is a NATS connection's
  wire, for unit tests that count the requests a NATS module makes.
- **A case asserts outcomes, never durations.** Any rule about time (intervals, leases, bounds, pacing) is decided by a
  core on the clock it is given and proven with a virtual clock. A door or flow configures short intervals only so its
  outcome arrives soon, waits for the event, and never reads the machine's clock to judge it. One watchdog bounds every
  wait.
- **Expensive places are built once and shared by isolation, not rebuilt per case.** A NATS server is started once per
  file and each case gets an account of its own; a local board is a folder per case.
- **A test counts once it has failed**: red before the code, or broken once by hand after the work. No apparatus
  replays breaks.
- **A code rule is a lint rule**, never a test that reads the source.

### 3.2 Test kinds

A test's kind is its file's suffix, and nothing else.

- **`*.test.mjs`, unit.** Starts no process, writes no file, opens no socket, waits on no real time; reads a committed
  file at most once per run. Collaborators are passed in; nothing is patched, `process.stdout` included. Enforced by a
  lint rule: a unit file, and every fixture a unit file may import, cannot import `node:child_process`, `node:net`,
  `node:http`, the writing calls of `node:fs`, or a fixture that builds a place. Fixtures are split by what they build:
  values (unit-safe) and places (door and flow only), so the rule is an import boundary, not a list of files.
- **`*.integration.mjs`, door.** One door across its real boundary, named for the door: a command; a real board
  through its port, the one port suite run on the local and the NATS board; a hook command, fed event JSON recorded from the
  real harness by the harness suite, asserting what the command writes and answers.
- **`*.flow.mjs`, flow.** One major flow end to end through the commands. Flows run the commands from `dist/` in the
  full gate, and from `bin/` while iterating, so the dist re-run disappears rather than being shrunk.
- **The harness suite**, real sessions of each installed harness, is never-silent's: its kind and place are its own,
  outside the full gate (§3.3).

### 3.3 Gates

| Gate | Runs | Target | When |
| --- | --- | --- | --- |
| `quick-gate` | eslint (the clock rule and the unit-purity rule included), then the unit tier | 15 s | while iterating; on every push, in CI |
| `check:docs` | as today | — | on every push, in CI; documents-only changes; inside the full gate |
| `check:dist` | as today | — | on every push, in CI; inside the full gate |
| `full-gate` | quick gate, `check:docs`, `check:dist`, the door tier from `bin/`, the flows from `dist/` | 90 s at load < 16 | once, when the work is done; its last run is on the merge's result |
| ship | `full-gate`, then the harness suite, never-silent's own npm script: real sessions of each installed harness against the built doors | outside the 90 s | at every ship |

`full-gate` stays hermetic: no network, no model turns, nothing installed but Node and `nats-server`. The harness suite
is never part of it.

Each gate's last line is `quick gate wall time: <seconds> s` (and `full gate wall time: …`), to the hundredth, printed
by the gate itself, and `TESTING.md` records each figure with its revision and the one-minute load at its start and
end. A time taken on a busy machine measures the machine, so a figure without its load is not recorded.

`TESTING.md` names the runner each tier uses: `node --test` runs each file in a process of its own, files in parallel,
so a case that leaks state to another file's cases is not caught by the gate; a fixture that holds state for a run
says so in the catalogue. No test sends a process a crash signal (`SIGQUIT`, `SIGABRT`, `SIGSEGV`), which the operating
system answers with a crash report; a case that must kill a process uses `SIGKILL` or `SIGTERM`.

**The harness suite.** The owner's decision: real sessions of each installed harness, one case per event and scenario
the harness offers, run at every ship, built by never-silent, whose design already holds those scenarios and a way to
drive real sessions. Each real session costs model turns and minutes, so it is outside the full gate. Each run records
the event JSON each harness sent our hooks; the hook commands' door tests are fed those recordings, so a harness
upgrade that changes its events shows in the next ship's run and the recordings it leaves. The stand-in harness
sessions are removed once the harness suite is on `main`; until then they stay, as a residual named in
`TECH_DEBT.md`, since removing them first would leave the hooks' wiring unproven.

### 3.4 Integration tests by change

A rule, plus one short table of flows.

- A change to a core under `src/` runs its unit tests (the quick gate).
- A change to a door runs that door's `*.integration.mjs` file, named for it.
- A change to an adapter (`src/local/`, `src/nats/`) runs the port suite on that board and the adapter's door file.
- A change to a harness row, a hook or a plugin runs that harness's door cases.
- A change that alters what a flow observes runs that flow, from the table: post and listen, forwarder down and up,
  forwarder failover, crash recovery (local), server outage (NATS), grants change, a wake per harness, the recorder,
  NATS onboarding.
- A change to a fixture runs every file that imports it.

### 3.5 Fixtures and traps

The catalogue lists each fixture with what it builds and what it costs (the map's fixture table is the starting
point). The changes the strategy makes to them:

- **The board port suite** grows from `wake-records.mjs` into the one suite each real board passes: the local adapter
  and the NATS adapter. It covers what the port promises about storage and order over
  the operations `PORT_OPERATIONS` lists: what a post leaves, what `take`, `nextUnread`, `markRead` and `commitWake`
  see and commit, presence, the armed receiver, facts and records. It does not re-prove grants or visibility: those
  rules are the pure cores' (`grants`, `forwarder/decisions`), proven once in their unit tests. The suite carries
  one case per kind of refusal a port reports, to show the adapter wires the core in (on the local board by calling
  it, on NATS through server permissions), never a case per rule. Cases scattered across local-only and NATS-only files that are about the port
  move into it.
- **The receiver's in-memory board retires.** The receiver is a loop of board calls that decides as it goes; its
  decisions (which unread messages a wake gathers within the row's bound, whether the interval allows a wake, what a
  lost wake commit means, when presence is renewed or withdrawn) become pure functions of what the loop observed, and
  their tests hand them those observations. The loop that is left only calls them, and is proven by the port suite,
  the harness door cases and the wake flow on each board. The races the fake scripts today (a newer receiver, a wake
  committed elsewhere) become values the decisions are handed; that the real boards produce them is the port suite's.
- **One `nats-server` per file**, doors and flows alike, each case in an account of its own, as
  `nats-server-permissions` already does.
- **One Node start per command run.** The supervisor's extra Node process per command is the largest per-case cost;
  the builder finds the cheapest way to keep "every child dies with its file" without it, or measures that it cannot.
- **No polling through processes.** A wait that polls with `board.run` waits on the event instead (a listen, a pass
  marker, a file watch).
- **Bulk fixtures** (20,000 outbox files, 30,000 records) are built once per run and copied, or the rule they prove
  moves to a core with a counted fake.

Traps to state: a new worktree needs `npm ci`; `nats-server` must be on the path for NATS doors and flows; never two
full gates at once on one machine; never break a file for the break pass while a gate runs.

## 4. The map

Times are each file run alone, `--test-concurrency=1`, one file after another, at loads that moved from 10 to 52
during the series. The load is part of each figure: the same `local.integration` took 161 s at load 42 and 54 s from
`dist/` at load 12.

**Removing files alone does not shorten the gate.** The integration tier without `nats-receiver`, run as the gate runs
it (files in parallel), took 256 s wall at a load of 17 rising to 25, longer than the whole tier inside the first full
gate (155 s at a lower load). Files run in parallel, so the wall time is the slowest file's time under the load the
others add, and `local-receiver` is that file. The lean gate comes from moving the receiver's rules down and keeping
every door and flow file short, not from deleting the dist re-run alone.

| Today | Measured | Goes to |
| --- | --- | --- |
| dist re-run of `local`, `local-receiver`, `nats`, `nats-receiver` | 159 s in the gate (372 s run alone) | removed; the flows run from `dist/` instead |
| `nats-receiver` (A4, A5, A6, A14, A15, A17 on NATS) | 121 s at load 42 | removed: the claims are receiver-core rules; the port differences move to the port suite; A14's `verifiedBy` and A5's armed race stay as NATS door cases |
| `local-receiver` (the same suites on local) | 211 s at load 48 | rules to unit tests of `src/receiver/*`, `frame`, `harness-rows`, `agy/stop`, most already covered; one wake per harness row stays as the wake flow; A15's duration case becomes a virtual-clock unit case |
| `local`, `nats` (A1, A2, A3, A7, A9, A13, too-large, show, forwarders, grants-faults, A10, A11) | 161 s, 155 s | rules (grants, refusals, threads, ids, visibility) to unit tests; adapter claims to the port suite; post-and-listen, forwarder down and up, failover, grants change and the recorder stay as flows on each board |
| `local-identity` | 91 s | ownership and id-reuse rules to unit tests; file modes, owners and links stay as the local adapter's door |
| `local-record`, `local-outbox`, `local-backlog`, `local-members-input`, `local-unreadable` | 37, 22, 6, 8, 7 s | crash recovery stays a flow; the forwarder pass plan (bounded work, oldest first, skipping a broken member) becomes a core with a counted fake; file handling stays as local door cases |
| `local-wake`, `local-wake-rewrite`, `local-unread`, `nats-wakes` | 33, 16, 16, 18 s | the 16 wake-matrix cases are frame and receiver rules already unit-tested; the port cases join the port suite |
| `local-waiting-receivers` (one case, 30,000 records under contention) | 8 s | stays as a local adapter door case: the query's cost under SQLite contention is the adapter's, and only a real record shows it; its records are built once per run and copied |
| the `nats` cost cases (the 1,000-publish listing count, the overrun bound, the catch-up) | inside `nats`' 155 s | to unit tests that count requests against the stub connection, where the rule is the NATS modules' (`unread`, `history`) |
| `forwarder-acknowledgements`, `nats-submission`, `nats-doors`, `nats-member-operations`, `nats-server-permissions` | 16, 6, 17, 2, 0.7 s | stay as doors, with `nats-doors` and `nats-submission` on a server per file |
| impure `*.test.mjs` files (process, file or socket) | 0.1–5.5 s each | to door files named for their door; the rule inside each, where there is one, to a unit test of a core (the map names them) |

**Missing cores** the map found, each a pure function the rules move into: the receiver's decisions (§3.5); who may list whose posts (today in both
adapters' history readers); which facts a reader may see (inline in the local adapter); the forwarder's pass plan; the
NATS unread rule (which entries a look settles); outbox tidying; the recorder's default view path.

**Duplicates** removed outright: forwarder failover, queued-then-delivered, the server-gone `no-board` translation and
the narrower-credential `not-granted` case each appear in more than one file.

**Fixtures shared**: the board port suite over the two real boards; the NATS server per file; the recorded harness events, written by the harness suite; the place fixtures behind the new lint boundary.

## 5. Constraints and non-goals

- Every acceptance criterion a test title carries today (A1–A17 and the rest) keeps a test titled with it, at whatever
  layer now proves it; a criterion with no test left is a finding, not a deletion.
- No production behaviour changes. A missing core is extracted, not redesigned; where extracting it changes a door's
  output, that is a defect of the move.
- The harness suite is not built here; never-silent builds it.
- No mutation apparatus, no list of tests kept beside the gate, no duration budgets per case.

## 6. Left to the builder

The supervisor replacement or its measured cost; the exact lint mechanism for the unit-purity boundary; the order of
moves within a step; the flows' file layout; whether the door tier needs a concurrency cap once measured.
