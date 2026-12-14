# A lean, layered test suite: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every rule proven once by a unit test of a pure core, each door by a focused test across its real boundary,
and each major flow by one end-to-end case run from `dist/`, with `TESTING.md` stating the strategy and the full gate's
measured time.

**Architecture:** three layers marked by file suffix (`*.test.mjs` unit, `*.integration.mjs` door, `*.flow.mjs` flow);
a lint boundary keeps the unit tier pure; every rule is a pure core tested with values, with no stand-in board; one
port suite runs on the local and the NATS board, each harness has door cases per event and scenario, and the flows,
per board type, replace the dist re-run.

**Tech stack:** Node 24 ESM, `node --test`, eslint, `nats-server`. No new dependency.

**Spec:** [`2026-12-12-085249-test-strategy-design.md`](2026-12-12-085249-test-strategy-design.md), with the case map
[`2026-12-12-085249-test-strategy-map.md`](2026-12-12-085249-test-strategy-map.md). This plan restates neither.

**Journal:** [`.journals/2026-12-12-085249-test-strategy.md`](../../.journals/2026-12-12-085249-test-strategy.md).

## Implementation handoff

- **Branch:** `implement/test-strategy`.
- **Merges into:** `main`; the branch's base for review is `a95e96f` (main, forwarder-on-demand included, merged in
  after planning).
- **Tests:** written and reviewed on the standard in `TESTING.md` and the fixtures it points to; give the same
  instruction, naming that file, to any subagent that writes or reviews tests. From T1 on, that file states this
  design's strategy.
- **Gates:** the quick gate on each task; the door and flow files a task touches, one at a time; the full gate once,
  in T8.
- **Order:** T0, then T1, then T2. T3, T4 and T5 follow T2; T5's suite cases for wake commits come after T4. T6 needs
  T3–T5. T7 needs T6. T8 and T9 last.
- **Moving a case is not deleting it.** A case leaves an integration file only in the commit where the test that now
  proves its claim exists and has been seen failing for that claim; the commit message names both.

## Global constraints

- No production behaviour changes. Extracting a missing core leaves every door's output byte-identical; a difference
  is a defect of the move.
- Every acceptance-criterion id a test title carries at the effort's base (`A1`–`A17` and the others) is carried by a
  test title at its end.
- No case reads the machine's clock to judge a duration, sleeps a fixed time, or carries a time limit of its own;
  every wait ends at the watchdog.
- No test writes inside the repository; every place is under the system's temporary folder and removed.
- No mutation apparatus, registry of breaks, list of tests beside the gate, or per-case time budget.
- A source file is at most 400 lines.
- No name of another project of the owner appears anywhere in the repository.

## Review focus

1. **A unit file that reaches a process through a fixture**, not an import of its own: the lint boundary refuses it,
   because a values fixture may import nothing a places fixture may. Owned by T2.
2. **A receiver decision handed an observation the real boards never produce**, such as a lost wake commit with no
   newer wake: the decision's tests take their observations from what the port suite shows each board returning, and
   the wake flow runs the real loop on each board. Owned by T4 and T5.
3. **A flow passing from `bin/` while the vendored build is broken**: the full gate runs the flows from `dist/` only,
   so a broken vendored command fails the gate. Owned by T6.
4. **A NATS case leaking into another's account** once cases share one server per file: each case's subjects and
   buckets are its account's, and a case reading another's sees nothing. Owned by T5.
5. **A receiver flow under heavy load**: no flow asserts a time, so a slow machine makes it slower, never red, up to
   the watchdog. Owned by T6, measured in T8.

## Acceptance criteria

Each is run from the worktree's root. The baseline is at `cb85394` unless it says otherwise.

| Id | Behaviour | Invocation | Assertion | Baseline |
| --- | --- | --- | --- | --- |
| S1 | The quick gate reports its time | `node --run quick-gate` | last line matches `^quick gate wall time: \d+\.\d\d s$`, exit 0 | no such line |
| S2 | The full gate reports its time | `node --run full-gate` | last line matches `^full gate wall time: \d+\.\d\d s$`, exit 0 | no such line |
| S3 | A unit file cannot start a process, write a file or open a socket | a scratch `test/purity-probe.test.mjs` importing `node:child_process`, then one importing a places fixture; `npx eslint test/purity-probe.test.mjs` | exit 1 naming the rule, for each; file removed after | exit 0 (to be observed in T2) |
| S4 | The unit tier is pure | `node --run quick-gate` | exit 0 with S3's rule on | — (the impure files listed in the map fail it) |
| S5 | Every criterion id survives | ``grep -rhoE "(test\|describe)\(['\"`][A-Z]+[0-9]+[a-z]?\b" test \| sed -E "s/.*\(['\"`]//" \| sort -u`` at the base and at the end | the end's set contains the base's | `A1 A10 A11 A13 A14 A15 A17 A2 A3 A4 A5 A6 A7 A9` at `cb85394`; re-recorded in T0 |
| S6 | Each real board passes the one port suite | `node --test test/board-port-local.integration.mjs test/board-port-nats.integration.mjs` | exit 0, each running the same case titles | no such suite |
| S7 | The flows run from `dist/` and fail on a broken vendored command | break the vendored `board` in `dist/` to exit 3, then `BOARD_COMMANDS_FROM=dist node --test "test/**/*.flow.mjs"` | exit non-zero, a flow naming the command; restored, exit 0 | no flows |
| S8 | No re-run of suites from `dist/` and no receiver suite on NATS | read `package.json`'s `full-gate` | it runs `test/**/*.flow.mjs` from `dist/` and no `*.integration.mjs` from `dist/`; `test/nats-receiver.integration.mjs` is gone | both present |
| S9 | No case judges a duration | `grep -rnE "\.at - |Date\.now\(\) - |performance\.now" test` | no match in a case | A15's `calls[1].at - calls[0].at` |
| S10 | Receiver flows hold under load | with a CPU burner holding the one-minute load above 30, run the wake flow file 5 times | 5 passes, recorded in the journal with the load | receiver cases fail under load (the brief) |
| S11 | The time is recorded | `TESTING.md`'s gate table | each gate's time with revision and load at start and end | no times |

## Tasks

### [x] T0: Re-map against main

- [ ] Merge `main` into the branch (`git merge main`); forwarder-on-demand changes many test files and may have merged.
- [ ] For each test file the merge changed, re-read its cases against the map and update the map's rows in
  `specs/done/2026-12-12-085249-test-strategy-map.md`.
- [ ] Record S5's base set in the journal: the command's output, verbatim.
- [ ] Commit: `test-strategy: the case map against main`.

### [x] T1: `TESTING.md` states the strategy, and the gates report their time

**Files:** `TESTING.md`, `package.json`, `scripts/timed.mjs` (new), `test/timed.test.mjs` (new),
`test/timed.integration.mjs` (new).

- `TESTING.md`: the five sections of the design's §3, in that order, with its principles stated in the file; front
  matter `paths: ["test/**"]` so it loads with a test file open; the fixture catalogue from the map's fixture table,
  updated as later tasks change fixtures.
- `scripts/timed.mjs <name> -- <command…>`: runs the command, prints `<name> gate wall time: <seconds> s` to the
  hundredth as its last line, and exits with the command's status. Its pure part, `wallTimeLine(name, ms) -> string`,
  is unit-tested with values; the door test runs it on `node -e "process.exit(3)"` and asserts exit 3 and the line.
- `package.json`: `quick-gate` and `full-gate` run through `scripts/timed.mjs`.
- [ ] Write `test/timed.test.mjs` (`wallTimeLine('quick', 12345)` is `'quick gate wall time: 12.35 s'`) and see it red.
- [ ] Implement; write and run the door test; run S1.
- [ ] Commit: `test-strategy: TESTING.md states the layers, and each gate prints its wall time`.

### [x] T2: The unit tier is pure, by an import boundary

**Files:** `eslint.config.mjs`; `test/support/values/` and `test/support/places/` (fixtures moved into them by what
they build); every impure `*.test.mjs` file the map lists.

- The lint rule: for `test/**/*.test.mjs` and `test/support/values/**`, `no-restricted-imports` refuses
  `node:child_process`, `node:net`, `node:http`, `node:dgram`, the writing names of `node:fs` and `node:fs/promises`,
  and any path under `test/support/places/`. A fixture that builds a place moves to `places/`; one that builds a value
  to `values/`.
- Each impure unit file is split as the map's unit table says: its rule, where it has one, becomes a unit test of a
  core (the map names `forwarder-record`'s liveness rule, `board-folder`'s path layout, the outbox's bound and order
  over names, the recorder's decisions in `recorder/recording.mjs` with values rather than over an in-memory view, `os-users`' cache, the OTLP endpoint config, the
  watchdog's refusal of a case's own timeout); the rest becomes a door file named for its door.
- `receive-door.test.mjs` stops patching `process.stdout.write`: `finish` in `src/process-io.mjs` takes the writer.
- [ ] Observe S3's baseline (exit 0), add the rule, observe S3 red-to-refusal (exit 1).
- [ ] Move fixtures; split each impure file; each moved rule test seen red against a break of its rule.
- [ ] Run S4 and each new door file.
- [ ] Commit per door family, each message naming what moved where.

### [x] T3: The missing cores, and the rule cases moved down

**Files:** new pure modules under `src/` for the cores the design's §4 names; their `*.test.mjs`; the integration
files whose LOGIC rows the map lists.

- Cores: who may list whose posts (from both adapters' `history.mjs`); which facts a reader may see (from
  `local/adapter.mjs`, beside `messageShownTo`, which gains tests of its own); the forwarder's pass plan (bounded work
  per pass, oldest first, one decision call, passing over a broken member), counted with a fake record; the NATS
  unread rule and its request count against `test/support/values/nats/stub-connection.mjs`; outbox tidying; the recorder's default
  view path. From the re-map at `a95e96f`: the forwarder starter's decisions in `src/local/forwarder-starter.mjs`
  (whether to start, the retry interval, when to give up, whose output becomes `forwarder.log`), so
  `test/support/places/local/fake-board-entry.mjs`, a stand-in for the package's own `board` entry, retires; and the relative
  `BOARD_CONFIG` resolution in `src/config.mjs`, given a unit test. Each adapter calls its core; its output does not change.
- Group the moves by the mechanism that put each rule in a door: a rule decided in adapter or command code, or a
  collaborator reached as a global (the clock, `process.stdout`, the environment). A move is closed when the rule is
  in a core and the door only calls it, not when the case has a new home; a second case on the same mechanism is the
  same move.
- Each LOGIC row of the map whose claim a unit test already covers: the integration case is removed in the commit
  that cites the covering test's title. Each whose claim is not covered: the unit test is written first, seen red,
  then the case is removed.
- A15's duration case becomes a virtual-clock unit case of the receiver's pacing (S9).
- [ ] Per core: test red, extract, adapters call it, the core's and adapter's existing tests green, then remove the
  integration cases it now owns.
- [ ] Run S9.
- [ ] Commit per core.

### [x] T4: The receiver's decisions are pure, and its in-memory board retires

**Files:** `src/receiver/receiver.mjs` (the loop); new pure modules beside it for its decisions;
`test/receiver.test.mjs`, `test/receiver-wakes.test.mjs`, `test/receiver-presence.test.mjs`;
`test/support/values/receiver/memory-board.mjs` (removed).

- The decisions the design's §3.5 names leave the loop as pure functions of what the loop observed: which unread
  messages a wake gathers within the row's bound and how many wait after it; whether the interval allows a wake now;
  what a refused wake commit means (a newer receiver, or a wake committed elsewhere to read again); when presence is
  renewed or withdrawn. Each takes values (the observations, the clock's reading, the row) and returns the next step.
- The loop keeps its signature, `receive({ port, member, harness, session, newRun, timeout, interval, presence,
  receiver, effects })`, and its outputs; it calls the decisions and the port, and decides nothing itself.
- Each case of the three receiver unit files that runs over the memory board is rewritten as a case of the decision
  that owns its claim, with the observations as values, criterion ids kept in titles; the races it scripted become
  observations handed in.
- [ ] Per decision: its test red, extract, the loop calls it, the receiver's door and the wake cases green.
- [ ] Remove `test/support/values/receiver/memory-board.mjs`; a test still importing it fails to load, so the quick gate shows it.
- [ ] Commit per decision, then the removal.

### [x] T5: One port suite on the two real boards, and a NATS server per file

**Files:** `test/support/places/board-port-suite.mjs` (grown from `test/support/places/contract/wake-records.mjs`);
`test/board-port-local.integration.mjs`, `test/board-port-nats.integration.mjs`; `test/support/places/nats/server.mjs` (a server per
file, an account per case).

- **Interfaces.** `boardPortSuite(openBoard: () => Promise<{ portAs(member): Port, grant(table), close() }>)`
  registers the cases; each board file calls it with its factory. `Port` is `asPort`'s shape, `PORT_OPERATIONS`.
- Its scope is the design's §3.5: storage and order over every port operation, the observations T4's decisions take
  (a refused wake commit, a newer armed receiver), and one case per kind of refusal, not per rule.
- Port cases from local-only and NATS-only files (take/ack order, `nextUnread` woken by a post, records only for a
  non-poster, the armed-receiver race, presence withdrawal) move in. A14's `verifiedBy` and A5's armed race stay as
  NATS door cases.
- [ ] Suite cases written, red on each board where the claim is new, green (S6).
- [ ] Server per file: `nats-doors` and `nats-submission` move onto it; review-focus 4's isolation case written.
- [ ] Commit: the suite, then each board's file, then the server fixture.

### [x] T6: The flows, run from `dist/`, the harness doors, and the doors that remain

**Files:** `test/flows/*.flow.mjs` (one per flow in the design's §3.4 table); `test/harness-<harness>.integration.mjs`
(one per hook command, fed the harness suite's recorded events); `test/support/places/harness/` (the stand-ins, removed once the
harness suite is on `main`); `TECH_DEBT.md`; `package.json`'s `full-gate`; the remaining `*.integration.mjs` files,
renamed for their door; the files emptied by T3–T5 removed.

- Each flow is one sunshine path through the commands, on each board where the design's §4 says so, asserting the
  outcome only, on each board type (local and NATS) unless the flow belongs to one, such as crash recovery (local) or
  a server outage (NATS). The wake flow is one wake on each board. A NATS flow file uses one server, a case per
  account.
- The wake flow runs `board-receive` as a harness starts it and observes the hand-over on its output; no harness
  session, stand-in or real, takes part.
- Each hook command's door file is fed event JSON recorded from the real harness, one case per event the harness
  sends, and asserts what the command writes and answers. The receiver suites' per-harness cases move here or, where
  they are about the harness's own behaviour, to the harness suite's scenarios (named to never-silent); their rules
  are T4's.
- **The stand-in harness sessions.** If never-silent's harness suite is on `main` when this task runs, the stand-ins
  and every case built on them are removed in this task. If it is not, they stay and `TECH_DEBT.md` gets an entry:
  what they prove (only the model of each harness), and that they go in the change that lands the harness suite.
  Until the suite's recordings exist, the hook door tests are fed the event JSON today's tests use, and the
  recordings replace it when they land.
- `full-gate`: quick gate, `check:docs`, `check:dist`, `node --test "test/**/*.integration.mjs"`, then
  `BOARD_COMMANDS_FROM=dist node --test "test/**/*.flow.mjs"`.
- Duplicates the map names are removed. Each remaining integration file is named for the one door it tests.
- [ ] Per flow: write it, see it red against a break of the flow (a forwarder that never starts, a hook not
  installed), green.
- [ ] Mail never-silent the recording format the hook door tests read, and the per-harness cases that move to its
  suite.
- [ ] S7, S8.
- [ ] Commit per flow, then the gate change, then the removals.

### [x] T7: The fixtures' cost

**Files:** `test/support/places/run-board.mjs`, `test/support/places/supervisor.mjs`, `test/support/values/watchdog.mjs`, the bulk-fixture builders.

- One Node start per command: keep "every child ends with its file" without a supervisor process per command, or
  measure that it cannot be done and record why in `TESTING.md`'s traps.
- No wait polls with `board.run`: it waits on the event (a listen, a pass marker, a file watch).
- Bulk records and outbox files are built once per run and copied per case.
- [ ] Time each door and flow file alone before and after, with load; record in the journal.
- [ ] Commit.

### [x] T8: Measure, break pass, and the record of the time

- [ ] Commit. Run the full gate once (S2); record its time, revision and load in `TESTING.md` (S11). A time over the
  90 s aim is reported to the owner with the largest measured remaining cost.
- [ ] S10 under a CPU burner; record in the journal.
- [ ] The break pass over every test written or changed and not seen red before its code: one break each, the
  assertion that failed recorded in the journal.
- [ ] Commit.

### [x] T9: The record

- [ ] Follow the record half of shipping: bring the branch level with `main`, move this design, plan and map to
  `specs/done/`, write the `EFFORTS.md` entry for `test-strategy` in the shape its header describes, linking the
  design, the plan and the journal, review `CHART.md` for `test-strategy`, close the journal.
- [ ] The quick gate passes on the branch; commit.
