# Never silent: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every post ends in one of two facts, read or could-not-deliver, decided from what the board sees alone, in
every supported harness, each harness shipping its door, documented by a contract and exercised against real sessions
at every ship.

**Architecture:** a member's state is one current record in two layers: a baseline the board's own receiver writes
(waiter, harness process, its end) and a turn claim each harness's door writes. The state label is a pure function of
the record, the clock and whether the harness process lives. The forwarder writes an `undeliverable` fact by one pure
rule in which the baseline decides and the turn claim only holds back. Each harness is one row with an event map, one
built door in `dist/`, one section of `HARNESSES.md` and one file of the real-harness suite.

**Tech stack:** Node 24 ESM, `node --test`, esbuild for the one-file build. No new dependency.

**Spec:** [`2026-12-11-211950-never-silent-design.md`](2026-12-11-211950-never-silent-design.md). Parts by id are in
its section 5, criteria A21–A33 in section 7, facts F1–F5 and measurements M1–M6 in section 3, the parity rule in
section 2. This plan restates none of them.

**Journal:** [`.journals/2026-12-11-211950-never-silent.md`](../.journals/2026-12-11-211950-never-silent.md).

## Implementation handoff

- **Branch:** `implement/never-silent`, merging into `main`. Merges into `main`, left at `cb853941c2ded48e8e814848e05a594d63946895`.
- **Tests:** written and reviewed on the standard in `TESTING.md` and the fixtures it points to; give the same
  instruction, naming that file, to any subagent that writes or reviews tests. Logic lives in pure cores with unit
  tests; the real-harness suite proves only that each harness does what its row says, and stays small.
- **Gates:** the quick gate on each task, `npm ci && node --run quick-gate`, through the launcher the effort's brief
  names; the targeted integration suites for each flow a task touches; the full gate runs once the merge is authorised.
- **Real harnesses:** T1 and T11 run real sessions unattended in a scratch folder under `~/.cache/`, under the leave
  the owner gives with this plan's approval.
- **Order:** T1 first: its measurements set values T4, T5, T9, T10 and T11 use, and one that contradicts the design
  stops the build and goes to the owner. T2 → T3 → T4; T5 needs T2; T6 is independent of T2–T5; T7 needs T3, T4 and
  T6; T8 needs T7 and `forwarder-on-demand` on `main` (merge `main` when it lands, never wait for it before then); T9
  needs T4 and T5; T10 needs T1 and T7; T11 needs T9; T12 needs T5; T13 and T14 last.
- **Parity:** a case of the real-harness suite a harness cannot pass is fixed in this effort or goes to the owner as
  the decision to declare that harness unsupported (design §2). It is never recorded as a residual.

## Global constraints

- Every board command prints one JSON value, except the `agy` row's hand-over and a door's answer to its harness.
- A door's standard output is always valid for its harness's event; a door fails open.
- No unit or integration test runs a real harness, reads the machine's clock or sleeps a fixed time; every wait ends at
  the suite's watchdog (`TESTING.md`). Only `test/real/` runs real harnesses, and it asserts board facts and states,
  never a model's wording.
- The baseline fields of the record are written only by board code (the receiver, `board heartbeat`); the turn claim
  only by a harness's door.
- A source file is at most 400 lines.
- No name of another project of the owner appears anywhere in the repository.
- Each case is seen failing before its code; one break pass by hand at the end of each task covers any test not seen
  failing.
- The record never grows with use: one record per member, overwritten.
- `TESTING.md` gains one row for the real-harness suite and nothing more.

## Test layout

The tests of T4b onwards follow the testing standard the test-strategy effort writes into `TESTING.md`
(`specs/2026-12-12-085249-test-strategy-design.md` on its branch), agreed for this effort by mail
agent-board-2026-12-13-9. Where a task below names a test file or a board suite, this section decides its kind:

- **Every new decision is a pure core with unit cases over values** (`*.test.mjs`, touching no file, process, socket or
  clock): T4b's arming admission, T5's `meaningOf`, T6's fact and its `means`, T7's
  `undeliverableNow`.
- **A board case only where it proves the port's storage or order**, written as a case of the board port suite run on
  both boards: the member record holding its armed receiver (T4b), the wake record's first hand-over moment as the port
  reads it (T7, the first task that reads it through the port), the undeliverable fact as stored (T6). No case goes into the receiver's contract suites, and none into a NATS receiver
  suite.
- **The could-not-deliver outcome is one sunshine flow per board** (`*.flow.mjs`, local and NATS, from `dist/`), in place
  of T7's contract cases; T8's idle case is a door case of the local forwarder's starter.
- **The doors' tests are fed the recordings** the real-harness suite (T11) writes, as door tests (`*.integration.mjs`).
- **A test that writes files is a door file** (`*.integration.mjs`): T4's `local-owned-record` and
  `local-member-record-store` move there when the layout is adopted.
- **test-strategy is merged into this branch as soon as it is on `main`, before T5.** Until then, new cases are written
  in these shapes so they move without rework.

## Review focus

1. **Every harness's layer broken at once** (no door writes a turn event): every out-of-reach message still gets its
   fact after the bound, and nothing else changes. Owned by T7.
2. **A layer event from a session the record does not name**, such as one from a process a resume replaced: the
   record is left as it is. Owned by T2.
3. **A process id reused by another program after the harness ended**: the start time tells them apart, and the
   harness reads `gone`. Owned by T3.
4. **A message read between the forwarder's read of the record and its append**: no fact is written for a message
   whose read the record holds by the append. Owned by T7.
5. **A board written before this effort** (no records, a view without the new columns): members read `deaf`, the
   forwarder writes nothing before the bound has passed from a message's delivery, and an old view gets the answer the
   README states. Owned by T3, T6 and T7.

---

### [x] T1: Measure M1–M6, and write the contract's first draft (A30)

**Files:** Create `HARNESSES.md`, `AGENTS.md`, and `CLAUDE.md` as a symlink to `AGENTS.md`. Raw runs stay under
`~/.cache/agent-board-never-silent/`; each result goes into the journal under a dated entry.

- [ ] **M1–M6** as design §3 states them, each in a scratch folder with a door that dumps each event. M6 also records
      how a process's start time is read on macOS and on Linux.
- [ ] **Record** each result in the journal with the design choice it confirms or contradicts. A contradiction stops
      here and goes to the owner with the choice it changes.
- [ ] **Write `HARNESSES.md`** from the results, in the shape P-CONTRACT names: per harness, events and their meanings,
      hand-over, session and run, read, door, mechanisms not offered; then what a new harness must offer, each
      requirement naming its row field.
- [ ] **Write `AGENTS.md`**: what the repository is in two sentences, the parity rule of design §2 in its own words,
      the principle that every command and answer explains itself (P-SELF-EXPLAINING), a pointer to `HARNESSES.md`, and pointers to `TESTING.md`, `ROADMAP.md`, `EFFORTS.md` and `TECH_DEBT.md`. Then
      `ln -s AGENTS.md CLAUDE.md`; confirm `readlink CLAUDE.md` prints `AGENTS.md`.
- [ ] **Run** `node --run check:docs`; expect exit 0. **Commit.**

### [x] T2: The state core (P-STATE, A21, A22)

**Files:** Create `src/member-state.mjs`; test `test/member-state.test.mjs`.

**Interfaces:**
- Produces: `applyBaseline(record | undefined, { kind: 'waiter-armed' | 'renewed' | 'waiter-ended' | 'harness-ended',
  session, at, waiter?, until?, harness? }) -> record` and `applyLayer(record | undefined, { kind: 'turn-started' |
  'in-turn' | 'turn-ended', session, at, turnLease }) -> record`. A frozen record `{ session, waiter?, until?, harness?:
  { host, pid, startedAt }, ended?, turn: 'in' | 'out', turnSince?, turnUntil? }`. An event of another session leaves
  the record as it is, except `waiter-armed`, which takes it.
- Produces: `stateOf(record | undefined, { now, harnessLives: 'alive' | 'gone' | 'unknown' }) -> { state: 'working' |
  'listening' | 'deaf' | 'offline', since?: string, waiterAttached: boolean }`.
- Produces: `parseMemberRecord(text)`, `serialiseMemberRecord(record)`, refusing `bad-record`.

- [ ] **Write the failing cases**, each over a record written by hand: one per row of the design's state table; `a
      lapsed waiter is deaf from its lapse`; `a gone harness is offline whatever the leases say`; `a turn claim from a
      gone harness counts for nothing`; `a lapsed turn claim falls back to the baseline`; `a waiter whose harness is gone
      is not attached`; `an old session's layer event leaves a newer session's record`; `a waiter armed for a new
      session takes the record`; `no record is deaf with no since`; `text that is not a record is refused bad-record`.
- [ ] **Run** `node --test test/member-state.test.mjs`; see each fail for the missing module. **Implement**; run green.
- [ ] **Commit.**

### [x] T3: The record on both boards (P-STATE, A22, A23)

**Files:** Modify `src/adapter.mjs` (port), both adapters and their stores; retire `src/local/heartbeat.mjs` into the
record; create `src/harness-process.mjs` (the effect that answers whether a recorded process lives); `src/subcommands.mjs`
and `src/command.mjs` for `board state`. Tests: `test/harness-process.test.mjs`, `test/contract/a7-presence.mjs`
extended, a new `test/contract/a22-state.mjs` run by both boards' suites, `test/board-command.test.mjs`.

**Interfaces:**
- Consumes: T2.
- Produces: port operations `recordBaseline(member, event)`, `recordLayer(member, event)`, each a compare-and-set
  retried on conflict and refused `not-granted` from anywhere but the member's own state folder or credential; and
  `memberRecord(member) -> record | undefined`. `present(member)` and `memberState(member)` apply `stateOf` with the
  harness process checked through `harnessLives({ host, pid, startedAt }) -> 'alive' | 'gone' | 'unknown'`.
  `heartbeat(member, ttl)` becomes `recordBaseline(member, { kind: 'renewed', until })`.
- Produces: `board state <id>` printing `{ "state", "since" }`.

- [ ] **Write the failing cases:** `a process with the recorded id but another start time is gone`; `a process on
      another host is unknown`; and, on both boards, `a renewal and a turn's end written at once both land`; `another
      member's process writing the record is refused not-granted`; `present follows the state`; `board heartbeat alone
      keeps a member listening and never offline`; `a board with no records reads deaf`.
- [ ] **Run** them; see them fail. **Implement**; run both boards' suites and the quick gate green. **Commit.**

### T4: The receiver writes the baseline (P-STATE, P-DECIDE, A31)

**Files:** Modify `src/receiver/receiver.mjs`, `src/receiver/session-parent.mjs`, `src/receiver/commands.mjs`, both
adapters' wake records. Tests: `test/receiver.test.mjs`, `test/receiver-presence.test.mjs`,
`test/contract/a15-wakes.mjs`.

**Interfaces:**
- Consumes: T3's `recordBaseline`.
- Produces: the receiver writes `waiter-armed` with its harness process on arming, `renewed` in place of each heartbeat,
  `waiter-ended` as it ends while attached, and `harness-ended` where its parent has gone.
- Produces: port operation `releaseHandOver(member, { session, ids })`, used by a command row whose hand-over failed.
  A released message is handed again, and the wake record keeps the moment of its first hand-over to the run, which a
  retry does not move: T7 reads it as `handedAt`.

- [x] **Write the failing cases:** `a receiver records its parent as the harness process`; `a receiver that sees its
      parent go writes harness-ended`; `a codex hand-over that fails is handed again at the next look`; `a retried
      hand-over keeps the moment of its first`; `a receiver
      retired by a newer one writes nothing that ends the newer one's waiter`.
- [x] **Run**; see them fail. **Implement**; run the receiver unit tests and both boards' receiver suites green.
      **Commit.**

### T4a: Members read published views; a paused reader holds back nothing (P-VIEWS, A5)

The owner's rulings: members stop reading the record; a read the record cannot serve answers from the last views; a
member's own post or read is answered recorded once every view shows it; no backwards compatibility. P-VIEWS is what
must hold; the journal's entry on the design note records the shapes, write order and measured cost.

**Files:** `src/local/owned-record.mjs` (generalised from a member's own folders to any writer's, a refactor landed
first as its own step), a pure views core, the forwarder's publication step, the local adapter's reads (the record's
reading module goes), `TECH_DEBT.md` (the held-read entry closes; the stopped-forwarder residual is filed). Tests, in
the Test layout: unit cases for the views core and the adapter's answers over hand-written views; a door file for the
publication step against a real record; the port suite on both boards unchanged; the hot-journal cases of the local
adapter replaced by one pinning the answer from the last views.

- [x] **Design note**, reviewed and ruled by the owner.
- [x] **Refactor** `owned-record.mjs` to any writer's folders; its suites green. **Commit.**
- [x] **Write the failing cases:** `a member paused while it reads holds back no delivery`; `a read whose record a
      killed forwarder left mid-decision answers from the last views`; `a post is answered recorded only once every
      member's views show it`. **Run**; see them fail. **Implement**; the port suite and A5 on the local board green
      in the whole set twice. **Commit.**

### T4b: The member's record holds its armed receiver (P-STATE, A5)

A refactor that T4's reviews asked for. The board keeps the armed receiver apart from the member's record (a file on
the local board, the `receivers` bucket on NATS), so the core's rule that only the armed receiver may arm, renew or end
the waiter reads one store and commits to another: an arming that lands between the read and the commit lets a retired
receiver's end in, and the member reads deaf until the newer arming is recorded. Arming becomes a change of the
member's record, so one commit decides who is armed and what the waiter is.

**Files:** `src/member-events.mjs`, `src/member-records.mjs`, both adapters and their record stores, `src/nats/layout.mjs`
and `src/nats/permissions.mjs` where the `receivers` bucket goes, `src/receiver/waiter-record.mjs`. Tests: the core's,
A5 on both boards, the receiver-presence cases.

**Interfaces:**
- Produces: arming is `recordBaseline` of `waiter-armed` carrying the receiver and the one it `replaces` (the port has
  no separate arming call); `armedReceiver(member)` reads it from the record. A5 (one receiver per member, the newest)
  holds as before.

- [x] **Write the failing case:** `an arming that lands while a retired receiver writes its end leaves the member
      listening` and `an agy Stop between a receiver's arming and its presence does not send the session back
      again` (A6 and A17's agy cases; their assertions print the session's events), on both boards. **Run**; see it fail. **Implement**; A5, A15 and A17 green on both boards.
      **Commit.**

### T4c: The local wake record holds nothing while a writer is paused (P-DECIDE, A5)

T4 found that a process paused inside a write that holds the member's other writers silences the member, and replaced
the member record's writer lock with a store that holds nothing (`src/local/owned-record.mjs`). The local wake record
has the same class, narrower: a process paused inside one SQLite commit holds the member's other wake writers, so a
newer receiver cannot commit its wake. The wake record moves to the same store, so both member-owned records rest on
one primitive. Nothing reads a `wakes.sqlite` an earlier board left (the owner's ruling: no backwards compatibility).

**Files:** the local wake record's store, `src/local/adapter.mjs`. Tests: the wake-record contract
on the local board, a case pausing a receiver inside its wake commit.

- [x] **Write the failing case:** `a receiver paused inside its wake commit does not hold a newer receiver's wake`, on
      the local board. **Run**; see it fail. **Implement**; the wake suites green on both boards. **Commit.**

### T4d: Nothing a paused process holds can block another (P-DECIDE, A5)

The owner's ruling: never-silent closes it. A forwarder paused (Ctrl-Z, a sleeping machine) while it holds the
forwarder claim lock blocks every successor, so posts are answered queued and nothing, not even a could-not-deliver
fact, is written until it resumes. One paused mid-commit holds the record's write lock the same way (`TECH_DEBT.md`,
the stopped-forwarder entry). It is the fourth finding with one cause, after a member's held read of the record and
the views' publication: a lock or held read that a pausable process can keep without a bound.

**First a design note**, stating the class, not the case: on the local board, nothing a paused process holds can
block another process without a bound; every hold either lapses or cannot block. It lists every lock and held read the
local board takes (the claim, the lease, the record, the wake record, the member records, the views, the outbox) and
shows each meets it, so the next paused-process case is ruled out by the note rather than found by a test run. The
note goes to the owner before any code. Build on test-strategy's forced reproduction of the claim-lock case rather than
a new one. The note also covers a forwarder that a command starts and that misses its one-lease window to claim
the board under load: its posts are answered queued, nothing starts another forwarder, and the board goes silent.

**Files:** as the note names them. Tests: the forced reproduction; a door case per hold the note changes.

The owner's rulings on the note: the forwarder's lease becomes one owned record, which removes the claim lock; a
forwarder a command started is not killed when it misses its window; a record file is opened non-blocking, and only a
regular file is read; a listen and a receiver's wait ask for a forwarder once per lease slice; the rule stops at the
board folder, so the recorder's own view file is its caller's; and there is no upgrade path. The record's write lock is
not decided yet. Commit files replacing SQLite are prototyped first, and an adversarial review tries to reproduce, on
the prototype, the first release's failure rounds that led to SQLite (concurrent forwarders, lost views, name reuse).
The owner approves the build after that.

- [x] **Design note**, ruled by the owner, except the record's write lock.
- [x] **T4d-1.** Write the failing cases for the claim, the missed window, the non-blocking read and the waits.
      **Run**; see them fail. **Implement**; the whole set green twice. **Commit.**
- [x] **T4d-2.** Prototype the commit files and run the adversarial review, then get the owner's ruling. The
      review found that commits land soundly, but decisions trusted derived files that nothing checked or rebuilt.
      A lost head dropped messages, a lost link with a retry recorded a post twice, and a damaged view stopped every
      forwarder. That is the first release's failure again. **Ruling: SQLite stays the one authority.**
- [x] **T4d-3.** A successor that finds the lease lapsed while the old forwarder still holds the record's lock kills
      that holder, identified by host, pid and start time, and takes over. The views get a rule for being checked and
      rebuilt from the record: a view lost or damaged below the mark, including the mark itself, is published again.
      Rulings made while it was built: a lost view that no other view names reads as absent until the rotating check
      reaches it, accepted as debt; and a record put back or remade is told apart by a token on each commit, so views
      of another record are set aside. Views are written only while the record is held. A process outside the board
      holding the record open is recorded in TECH_DEBT and, for a user, in a new `KNOWN_LIMITATIONS.md` (the owner's
      choice: a user-facing file that the README points to in one line, kept out of the agents' entry file). Failing
      cases first; the whole set green twice. **Commit.**

### [x] T4e: A NATS connection failure is answered as what it is (P-SELF-EXPLAINING)

Three sightings, each in a different operation, share one cause: a failure of the NATS connection is not mapped, in
one place, to the board's own answer.
- A post whose connection reset answered `{"refused":"board-failed","why":"read ECONNRESET"}`.
- A member's wait rejected with a raw `read ECONNRESET` instead of `no-board`.
- Under load, a server's `Authentication Timeout` was refused `not-granted` ("the board's server refused the
  credential"), which tells the caller something false.

Remove the cause: one owner maps every connection-level failure (reset, timeout, closed, authentication timed out
versus authentication refused) to the board's answer, and every NATS operation goes through it.

**Files:** `src/nats/board-client.mjs` and what it names. Tests: unit cases over the mapping, one per connection error
the client can raise, including a stand-in no one listed; a door case for a reset mid-operation.

- [x] **Write the failing cases.** **Run**; see them fail. **Implement**; NATS port suite and door files green.
      **Commit.**

### [x] T4f: The suites pass on Linux as on macOS

The README supports Linux, but the suites had only ever run on macOS. A Linux run (Debian in Docker with an init
process, Node 24.8, nats-server 2.15.3, as a non-root user) found no board defect except one: a released lease read as
live when the clock stepped back, which T4d-3 closes. It did find three test-support defects that only show off macOS:
- `startedAlone` relies on `/bin/sh -c 'set -m; …'` for a process group. On Debian `/bin/sh` is dash, which drops job
  control without a terminal.
- A case restores `process.env.TMPDIR = before` where `before` was `undefined`, storing the text "undefined".
- A started-forwarder case's cleanup kills a forwarder that the board, in the test's own process, is still waiting on.
  Its folder removal then races the start's rename.

Two cases also skip on Linux, because their fixture path `/private/etc/shells` exists only on macOS. The test support's
`isRunning` reads a zombie as running.

**Files:** the test support and the cases named. Tests: each fix seen red on Linux first.

- [x] **Fix each**, with the Linux run as its failing check. The whole set passes on Linux and on macOS. **Commit.**

### [x] T4g: A receiver's end is recorded whatever the clock does (P-STATE, A21, A22)

A Linux run showed a receiver that had ended, its member still read as present. The machine's clock stepped back about
2 s every 30 s, and each failure fell within a second of a step. Two things in the state core let the clock decide:
- A waiter's end stamped earlier than the record's last change is left out, so the member reads `listening` until its
  lease lapses. Nothing repairs it sooner, since an ended receiver writes no later event.
- A waiter recorded as ended reads as attached while its `until` is later than the reader's clock.

`TECH_DEBT.md` records the first, to be revisited when a step leaves a state wrong for longer than its next event.

What must hold: a waiter's own events are ordered by that waiter, one process, and not by a clock; an end that is
recorded is an end, whatever time the reader's clock shows; and an event of a retired or ended waiter still changes
nothing. The same question is put to a harness's end, which names its process. Turn events come from separate hook
processes, so their order stays by the clock, and the debt entry is narrowed to them.

The same fault is in `board revoke`. It stamps the revocation with the clock, and the server refuses only credentials
issued at or before that time. Where the clock stepped back after the credential was issued, `revoke` answers `revoked`
and the credential goes on working: a Linux run had a revoked member's `board-read` served. Each issue makes a user key
of its own, so a key once revoked can be refused for good, whatever any clock shows.

**Files:** `src/member-events.mjs`, `src/member-state.mjs`, `src/nats/revocation.mjs`, `src/nats/installation.mjs`, their tests, the port suite, `TECH_DEBT.md`. Tests: pure
cases with a clock that steps back before an end, before a renewal and before a read, each red first; the receiver's
signal case repeated on the Linux machine whose clock steps, with no failure.

- [x] **State the rules, then fix**, for both boards through the shared core. **Commit.**

### [x] T4h: A damaged record harms only those it concerns (P-DECIDE)

T4e made this hold for the NATS board's forwarder: a decision is given what could be read and why the rest could not,
and asks in its own order. The local board does not meet it yet. Observed, with its record edited through SQLite:
- `facts` and `show` of a damaged message answer a member that may not read it `bad-record`, with part of its text.
- A damaged sender ends the forwarder, and another member's post is not answered.
- A member repeating its own damaged post with `--id` waits, and nothing says why.

The NATS board has one way left. A member with a client of its own can write an empty request whose headers the client
library refuses to read. The library reads the headers of an empty reply inside its own callback, where no caller can
catch what it throws, so the read is never answered: the forwarder asks for ever, no member's post is delivered, and
SIGTERM does not end it. The same message at a member's own `presence` key leaves `board present` of that member
unanswered. Seen on a real server, also before T4e. Candidate, its read alone tried: read what members write through the
stream's leader rather than by direct get, which needs `$JS.API.STREAM.MSG.GET.REQUESTS` for the forwarder, and the
like for `presence`. Whatever the mechanism, a read that is never answered ends within a stated bound and harms only
the request it was for, and a stop is obeyed while a read waits.

A delivered fact with no post under its id leaves a post made under that id unanswered, on a NATS board damaged by hand.

On both boards, a member's `listen`, `posts` or recorder may also fail whole on one damaged post it may read; this was
read in the code and not run.

What must hold, on both boards: what a member is told of a message it may not read is the same whether the message is
intact, damaged or absent; no record or request ends a serving forwarder or holds up another member; a member's own
request that meets a damaged record is answered with that reason; and one damaged message does not keep a member from
its others, while the member is told which one it was.

**Files:** `src/local/`, `src/nats/forwarding.mjs`, `src/nats/permissions.mjs`, the readers on both boards, the port suite. Tests: a port case per rule on both boards, with
the damage made by each board's own place, each red first.

- [x] **First, split the files this task works in that are over 400 lines,** by responsibility and with no change of
      behaviour: `src/nats/board-client.mjs`, `src/local/record-store.mjs`, `src/local/adapter.mjs`. **Commit.**
- [x] **Reproduce what was only read, then fix.** **Commit.**

### [x] T5: Each row's event map, the state door, and the contract held to the rows (P-LAYER, P-CONTRACT, A26, A30)

**Files:** Modify `src/receiver/harness-rows.mjs` (`events` on each row, from the design's table and T1),
`scripts/docs-check.mjs` (`HARNESSES.md` against the rows). Create `src/receiver/state-door.mjs`,
`bin/board-state.mjs`; add `board-state` to `package.json`'s `bin` and the build. Tests:
`test/harness-rows.test.mjs`, `test/state-door.test.mjs`, `test/docs-check.test.mjs`.

**Interfaces:**
- Produces: `meaningOf(harness, eventName) -> 'turn-started' | 'in-turn' | 'turn-ended' | undefined`.
- Produces: `board-state --as <id> --harness <name> [--session <id>] [--event <name>]`, reading the event on standard
  input as the row's other doors do (`--event` where the name is not in the input, as pi's extension gives it); exit 0
  with `{ "state", "since" }`, exit 1 with a reason on a refusal, never 2.
- Produces: `leases.turn` in `src/config.mjs`, default 600000.

- [x] **Write the failing cases:** for each row, each mapped event through the door writes its meaning, and an
      unmapped event writes nothing; `the receiver's door writes turn-started where the row maps its event`, so no event
      runs two commands; `check:docs fails where HARNESSES.md omits a row's event, and where it names one no row maps`.
- [x] **Run**; see them fail. **Implement**; run green with the quick gate and `node --run check:docs`. **Commit.**

### [x] T6: The undeliverable fact (P-UNDELIVERABLE)

**Files:** Modify `src/records.mjs`, `src/forwarder/decisions.mjs` where facts are made, `src/recorder/rows.mjs`,
`src/recorder/view.mjs`, `src/recorder/spans.mjs`, the `facts` answer in both adapters. Tests:
`test/records.test.mjs`, `test/recorder-view.test.mjs`, `test/recorder-spans.test.mjs`, `test/contract/a4-read.mjs`.

**Interfaces:**
- Produces: `newFact({ fact: 'undeliverable', about, by, at, state, since })`, the record's shape per kind.
- Produces: `facts(...)` giving `{ undeliverable: { at, state, since, means } }` beside the other times, and
  `meaningOfUndeliverable(state) -> string` and `meaningOfState(state) -> string` beside `FACT_KINDS`, the one place
  the board's wording lives; `board state` (T3) answers with `means` from it (A32).
- Produces: the view's facts table with nullable `state` and `since`.

- [x] **First, the local board names its form as one value,** as the NATS board does. It recognises an earlier build's
      record by a list of columns that record lacks, which grows with each change of form, and this task changes the
      form again. Candidate: SQLite's `user_version`. A record of any other form is refused as an earlier build's, and
      the list is gone. **Commit.**
- [x] **Then, the recorder's view keeps the order the board gave its messages in.** The view orders a thread by each
      message's `at`, which its sender's clock wrote, so a clock that steps back, or two senders whose clocks disagree,
      puts an answer before its question. README promises that a thread reads back in order. A Linux run whose clock
      stepped showed it, on case A11 of the recorder's flow. Candidate: a column holding the order the messages were
      taken in, with README's query and the thread's index using it. The failing case gives the messages falling times.
      **Commit.**
- [x] **Write the failing cases:** `board facts for an undeliverable message says it waits for the member's next
      session, that a plain re-post is a second message and the same --id is the same message, and that a later read
      means it was read`; `board state says what each state means`; `an undeliverable fact round-trips with its state and since`; `a read fact carrying
      state is refused bad-record`; `facts shows a read after an undeliverable, both`; `the view keeps the state and
      since`; `a span carries the undeliverable fact`; `an old view gets the answer the README states`.
- [x] **Run**; see them fail. **Implement**; run green. **Commit.**

### [x] T7: The forwarder writes it (P-DECIDE, A24)

**Files:** Create `src/forwarder/undeliverable.mjs`; modify `src/forwarder/run.mjs`, each board's forwarding pass,
`src/config.mjs` (`leases.undeliverable`, default 300000). Tests: `test/undeliverable.test.mjs`, a could-not-deliver
flow per board, port-suite cases (among them the wake record's first hand-over moment, read back
through the port on both boards).

**Interfaces:**
- Consumes: T3's `memberRecord` and `harnessLives`, T2's `stateOf`, the wake record's hand-overs, T6's fact.
- Produces: `undeliverableNow({ message, handedAt?, state, now, bound }) -> { state, since } | undefined`.

- [x] **Write the failing unit cases** over values written by hand: no waiter past the bound writes it; a dropped
      hand-over with a waiter writes it; `working` holds it back and a lapsed claim does not; `with no layer event ever
      written, every out-of-reach message still gets it`; the bound counts from the latest of delivery, the state's
      since and the hand-over; a read or an earlier undeliverable means none.
- [x] **Write the failing flow and port cases** (see Test layout): the flow, on each board, `a message to a member
      whose receiver ended gets one undeliverable after the bound, and a later read is recorded as well`; port-suite
      cases for what the store guarantees: `a second pass writes no second`, `a message read between the forwarder's
      record read and its append gets none`. `a waiter whose harness process is gone does not hold the fact back` and
      `a message read before the bound gets none` are unit cases of `undeliverableNow`.
- [x] **Run**; see them fail. **Implement**; run the unit file and both boards' suites green. **Commit.**

### [x] T8: The forwarder stays while a message waits for its outcome (A25)

**Needs** `forwarder-on-demand` on `main`: merged into the branch at `e117540`.

- [x] **Write the failing integration case:** `a local forwarder past its idle spell with an unread message to a deaf
      member keeps forwarding until the undeliverable fact is written, then ends`.
- [x] **Run**; see it fail. **Implement** the pass's idle count treating such a message as work; run green.
      **Commit.**
- [x] **A post whose forwarder cannot serve the board says why.** A post on a local board whose record an earlier build
      made waits with nothing said, stopped by hand at 240 s: each forwarder started for it refuses the record and
      ends, and the reason reaches only `forwarder.log`. What must hold: a command waiting for a forwarder that starts
      and refuses ends with that refusal's reason, its request left on the board or not written, and says which. A
      forwarder lost for any other reason is still waited on or replaced. Failing door case first, over a record in an
      earlier form. **Commit.**

### [x] T9: One built door per harness (P-DOORS, A27, A28)

**Files:** Create `plugins/claude/`, `plugins/pi/` (the extension, in the form pi loads, per M4), `plugins/codex/`
(per M2). Modify `plugins/agy/hooks.json` (the mapped events) and `scripts/build.mjs` (each door into `dist/`). Create
`test/recordings/<harness>/<event>.json`, seeded from T1's dumps under `~/.cache/agent-board-never-silent/probe/`. The
stand-ins in `test/harness/` are not extended: T11 removes them. Tests: `test/build.test.mjs`,
`test/contract/a6-rows.mjs`, a door test per harness fed the recordings.

- [x] **Write the failing cases:** `check:dist fails where a door is stale`; for each door, `without BOARD_MEMBER it
      touches no board`, `with a board refusal it answers its harness's valid shape` and `each recorded event the row
      maps writes its meaning`; `the built pi extension, loaded by a host that replays pi's recorded events, is woken,
      marks read and writes its turn events`.
- [x] **Run**; see them fail. **Implement**; run green, then `node --run build` and `node --run check:dist`.
      **Commit.**

### [x] T10: The second wake path, dropped (P-SECOND-WAKE)

Dropped by the owner's ruling on M5's result; the journal holds the measurement and the ruling.

### T11: The real-harness suite, at every ship (P-REAL, A29)

**Files:** Create `test/real/claude.real.mjs`, `test/real/pi.real.mjs`, `test/real/agy.real.mjs`,
`test/real/codex.real.mjs` and a shared driver beside them; add a `real-harnesses` script to `package.json`,
outside `full-gate`, which stays hermetic (the ship gate runs `full-gate`, then this script); add its row to
`TESTING.md`'s gate table. The driver writes each event JSON a harness sends the hooks to `test/recordings/`. Remove
`test/harness/stand-in-*.mjs`, moving each case that used them onto the receiver driven with recorded events, or onto
the real suite where only a real harness can prove it.

- [ ] **Write the driver:** it installs a harness's built door into a scratch folder under `~/.cache/`, starts a real
      session in a terminal multiplexer pane against a board in a temporary folder with short leases, and gives the
      case ways to post, wait for a fact or a state under the watchdog, type, kill the harness process, and take the
      session up again. It stops what it started and removes what it made, whatever the outcome.
- [ ] **Write each harness's cases** from the design's P-REAL table, offered mechanisms only, asserting facts and
      states. A harness not installed or not signed in fails with that reason.
- [ ] **Run** `node --run real-harnesses`; a case that fails is fixed (a unit case first, as for any defect) or goes to
      the owner as the decision to declare that harness unsupported.
- [ ] **Break pass:** for each harness, remove one mapped event from its door and see its layer case fail, and stop
      the receiver's arming and see its baseline case fail; restore each.
- [ ] **The completion report names `real-harnesses`** as the script the ship gate runs after `full-gate`.
- [ ] **Commit.**

### T12: Every command explains itself (P-SELF-EXPLAINING, A33)

**Files:** Modify `src/subcommands.mjs` and `src/command.mjs` (the one contract table, `--help` per subcommand, a bad
invocation's answer), `src/receiver/commands.mjs`, `src/recorder/command.mjs`, `src/agy/commands.mjs` and T5's
`board-state` door to answer from the same table. Test: `test/self-explaining.test.mjs`, `test/forms.test.mjs`.

**Interfaces:**
- Produces: `contractOf(command, subcommand?) -> { usage, does, prints, refuses }` from the one table every command's
  help is printed from; a `bad-invocation` answer `{ refused, why, contract }`.

- [ ] **Write the failing case** that walks every command and subcommand in the table: `--help` prints its contract, so does
      running it with no arguments, and an invocation missing a required argument is refused `bad-invocation` with that contract; `a table entry with
      no contract fails`; `a door's --help and bad invocation print the contract on standard error, its standard output
      left to its harness`.
- [ ] **Run**; see it fail for `board post --help` and the terse refusals. **Implement**; run green with
      `node --run check:docs`. **Commit.**

### T13: The documents

**Files:** `README.md`, `TECH_DEBT.md`, `HARNESSES.md`, `KNOWN_LIMITATIONS.md`.

- [ ] **KNOWN_LIMITATIONS.md:** read `TECH_DEBT.md` for every entry a user of the board would notice, and give each one
      a plain line in `KNOWN_LIMITATIONS.md`: what happens, when, and what to do about it. Each line points to its
      `TECH_DEBT.md` entry for a maintainer. `TECH_DEBT.md` stays the maintainers' record.

- [ ] **README:** the principle that the board's commands and answers explain themselves, so an agent learns them by
      using them; member state and `board state`; the undeliverable fact in `facts` and the view, with the principle
      that a could-not-deliver needs no resend, since the message waits for the member's next session, and that the
      board's answers say so themselves; `leases.undeliverable`
      and `leases.turn`; each harness's door and how it is installed, pi's in place of the extension the integrator
      wrote, pointing to `HARNESSES.md`; the wake path where T10 built it.
- [ ] **TECH_DEBT:** each deafness entry now says the post ends undeliverable; the failed hand-over entry loses its
      Codex case; the shell-wrapped receiver entry says the forwarder's host sees the harness gone; the Codex reads
      entry is removed or rewritten from T11's result.
- [ ] **HARNESSES.md** brought to what T9 and T11 built.
- [ ] **Run** `node --run check:docs`; expect exit 0. **Commit.**

### T14: The record, last

Follows the record half of the ship procedure the effort's brief names.

- [ ] **Merge `main`** into the branch; resolve conflicts on the branch.
- [ ] **Move** this design and plan to `specs/done/` (`git add specs`), and fix their links and the journal's.
- [ ] **Remove** ROADMAP.md's "A session the board cannot wake is never silent" and "pi as a shipped harness".
- [ ] **Write** EFFORTS.md's `### never-silent — <date>` entry: prose on what the effort delivered and what it learned,
      linking design, plan and journal.
- [ ] **Review** CHART.md for `never-silent` (`reviewed_for`, and its bullets where the build changed them).
- [ ] **Run** the quick gate; expect exit 0. **Commit**, and leave the branch ready to merge.
