# Never silent: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every post ends in one of two facts, read or could-not-deliver, in every supported harness, each seen
against a real session of that harness, and every harness ships its door.

**Architecture:** a member's state is one current record its harness's events overwrite, and the state label is a
pure function of it and the clock; the forwarder writes an `undeliverable` fact for a message out of reach for a bound,
by one pure rule over the state record and the wake record; each harness is one row, now with an event map, and one
built door in `dist/`.

**Tech stack:** Node 24 ESM, `node --test`, esbuild for the one-file build. No new dependency.

**Spec:** [`2026-12-11-211950-never-silent-design.md`](2026-12-11-211950-never-silent-design.md). Parts by id are in
its section 5, criteria A21–A31 in section 7, facts F1–F5 and measurements M1–M5 in section 3, the parity rule in
section 2. This plan restates none of them.

**Journal:** [`.journals/2026-12-11-211950-never-silent.md`](../.journals/2026-12-11-211950-never-silent.md).

## Implementation handoff

- **Branch:** `implement/never-silent`, merging into `main`.
- **Tests:** written and reviewed on the standard in `TESTING.md` and the fixtures it points to; give the same
  instruction, naming that file, to any subagent that writes or reviews tests.
- **Gates:** the quick gate on each task, `npm ci && node --run quick-gate`, through the launcher the effort's brief
  names; the targeted integration suites for each flow a task touches; the full gate runs once the merge is authorised.
- **Order:** T0 and T1 first. T1's measurements set values T4, T5, T9 and T10 use, and a measurement that contradicts
  the design stops the build and goes to the owner. T2 → T3 → T4; T5 needs T3; T6 is independent of T2–T5; T7 needs T3,
  T4 and T6; T8 needs T7 and `forwarder-on-demand` on `main` (merge `main` when it lands, never wait for it before
  then); T9 needs T5; T10 needs T1 and T7; T11 needs every earlier task; T12 and T13 last.
- **Parity:** a scenario a harness offers that T11 cannot make pass is fixed in this effort or goes to the owner as
  the decision to declare that harness unsupported (design §2). It is never recorded as a residual.

## Global constraints

- Every board command prints one JSON value, except the `agy` row's hand-over and a door's answer to its harness.
- A door's standard output is always valid for its harness's event; a door fails open.
- No test runs a real harness, reads the machine's clock or sleeps a fixed time; every wait ends at the suite's
  watchdog (`TESTING.md`). Real harnesses run only in T1 and T11, by hand.
- A source file is at most 400 lines.
- No name of another project of the owner appears anywhere in the repository.
- Each part is a pure core with doors at its edge; each case is seen failing before its code, and one break pass by
  hand at the end of each task covers any test not seen failing.
- The state record never grows with use: one record per member, overwritten.

## Review focus

1. **An event from a session the record does not name**, such as a `SessionEnd` from a process a resume replaced: the
   record is left as it is. Owned by T2.
2. **A renewal and a turn's end written at once by two processes of the member**: both land. Owned by T3, on both
   boards.
3. **A message read between the forwarder's read of the state and its append**: no undeliverable fact is written for
   a message whose read the record holds by the append. Owned by T7.
4. **A board written before this effort** (no state records, a view without the new columns): every member reads
   `deaf` since unknown, the forwarder writes nothing until the bound has passed from the message's delivery, and the
   recorder's answer for an old view is the one the README states. Owned by T3, T6 and T7.
5. **A member with no harness that only runs `board heartbeat`**: it reads `listening` while its lease is live and is
   never offline. Owned by T3.

---

### T0: The parity rule as the repository's instruction (A30)

**Files:** Create `AGENTS.md`; create `CLAUDE.md` as a symlink to it.

- [ ] **Write** `AGENTS.md`: what the repository is in two sentences, the parity rule of design §2 in its own words,
      and pointers to `TESTING.md`, `ROADMAP.md`, `EFFORTS.md` and `TECH_DEBT.md`. It names no other project.
- [ ] **Link** `ln -s AGENTS.md CLAUDE.md`; confirm `readlink CLAUDE.md` prints `AGENTS.md`.
- [ ] **Run** `node --run check:docs`; expect exit 0.
- [ ] **Commit.**

### T1: Measure M1–M5 against the real harnesses

**Needs the owner's leave first** for any run that lets a harness act without a person approving it, in a scratch
folder under `~/.cache/agent-board-never-silent/probe/`. Ask before such a run and use the form the owner allows.

**Files:** none in the repository. Each result goes into the journal under a dated entry, raw runs kept beside it.

- [ ] **M1 (Claude Code).** A settings file whose hooks dump each event: record `SessionStart`'s source for
      `claude --continue` and `claude --resume <id>`; whether `SessionEnd` fires on a closed terminal (the
      multiplexer's pane killed) and on `kill -9`; whether a turn an `asyncRewake` exit starts, idle and busy, runs
      `UserPromptSubmit`; whether a `Stop` hook runs with `asyncRewake`.
- [ ] **M2 (Codex).** How hooks are configured for one user; each hook's input; whether `UserPromptSubmit` carries text
      `codex queue` queued; whether a queued message reaches an idle interactive session with nothing typed.
- [ ] **M3 (agy).** The signal a background receiver gets on compaction, resume and a closed terminal; whether a fork
      exists; the longest stretch without a hook event in a turn of ordinary work (a long tool call).
- [ ] **M4 (pi).** An extension loaded by `pi -e <file>` that dumps each event and keeps a child: which events fire on
      `--continue`, `--resume`, `--fork`, compaction and SIGHUP, and that the child stays across them.
- [ ] **M5 (second wake).** For each harness, a command naming the session from outside it (such as `codex queue
      --resume`, a resumed print-mode run, or keystrokes sent to its pane) tried on a session whose receiver cannot
      reach it; record what woke and what did not.
- [ ] **Record** each result with the design choice it confirms or contradicts. A contradiction stops here and goes to
      the owner with the choice it changes.
- [ ] **Commit** the journal entry.

### T2: The state core (P-STATE, A21, A22)

**Files:**
- Create: `src/member-state.mjs` — the record, events applied to it, and the label.
- Test: `test/member-state.test.mjs`.

**Interfaces:**
- Produces: `STATE_EVENTS = ['turn-started', 'turn-ended', 'receiver-armed', 'renewed', 'receiver-ended', 'session-ended']`.
- Produces: `applyEvent(record | undefined, { kind, session, at, receiver?, until? }) -> record`, a frozen record
  `{ session, turn: 'in' | 'out', turnSince, receiver?, until?, ended? }`; an event of another session leaves the
  record as it is, except `turn-started` and `receiver-armed`, which take it.
- Produces: `stateOf(record | undefined, now) -> { state: 'working' | 'listening' | 'deaf' | 'offline', since?: string }`.
- Produces: `parseStateRecord(text)` and `serialiseStateRecord(record)`, refusing `bad-record` as the heartbeat's
  parser does.

- [ ] **Write the failing cases**, each over a record written by hand: one per row of the design's state table;
      `a lapsed lease is deaf from its lapse`; `an ended session is offline whatever its lease`; `a receiver that ended
      outside a turn is deaf from its end`; `a receiver that ended in a turn stays working while the lease lives`;
      `an old session's session-ended leaves a newer session's record`; `a new session's turn-started takes the
      record`; `no record is deaf with no since`; `a record that does not parse is refused bad-record`.
- [ ] **Run** `node --test test/member-state.test.mjs`; see each fail for the missing module.
- [ ] **Implement**; run green.
- [ ] **Commit.**

### T3: The state record on both boards (P-STATE, A22, A23)

**Files:**
- Modify: `src/adapter.mjs` (port), `src/local/adapter.mjs`, `src/nats/adapter.mjs` and their stores; retire
  `src/local/heartbeat.mjs` into the state record; `src/subcommands.mjs`, `src/command.mjs` for `board state`.
- Test: `test/contract/a7-presence.mjs` extended, a new contract case file `test/contract/a22-state.mjs` run by both
  boards' suites, `test/board-command.test.mjs`.

**Interfaces:**
- Consumes: T2's `applyEvent`, `stateOf`.
- Produces: port operations `recordEvent(member, event) -> record`, a compare-and-set applied with `applyEvent` and
  retried on conflict, refused `not-granted` from anywhere but the member's own state folder or credential; and
  `memberState(member) -> { state, since? }`. `present(member)` becomes `memberState` being `working` or `listening`;
  `heartbeat(member, ttl)` becomes `recordEvent(member, { kind: 'renewed', until })`.
- Produces: `board state <id>` printing `{ "state", "since" }`.

- [ ] **Write the failing contract cases**, on both boards: `a renewal and a turn's end written at once both land`;
      `another member's process writing the record is refused not-granted`; `present follows the state`;
      `board heartbeat alone keeps a member listening and never offline`; `a board with no state records reads deaf`.
- [ ] **Run** the local and NATS contract suites for these cases; see them fail.
- [ ] **Implement** the store on each board (where it lives is the builder's, design §8) and the subcommand.
- [ ] **Run** both suites and the quick gate green.
- [ ] **Commit.**

### T4: The receiver writes the session's lease (P-STATE, P-DECIDE, A31)

**Files:**
- Modify: `src/receiver/receiver.mjs`, `src/receiver/commands.mjs`, both adapters' wake records (a hand-over released).
- Test: `test/receiver.test.mjs`, `test/receiver-presence.test.mjs`, `test/contract/a15-wakes.mjs`.

**Interfaces:**
- Consumes: T3's `recordEvent`.
- Produces: the receiver writes `receiver-armed` on arming, `renewed` in place of each heartbeat, `receiver-ended` as
  it ends while armed, and `session-ended` where its parent has gone.
- Produces: port operation `releaseHandOver(member, { session, ids })`, used by a command row whose hand-over failed,
  so the run's next look hands them again.

- [ ] **Write the failing cases:** `a receiver that sees its parent go writes session-ended`; `an exit hand-over leaves
      the member working while its turn's lease lives`; `a codex hand-over that fails is handed again at the next look`;
      `a receiver retired by a newer one writes nothing that ends the newer one's lease`.
- [ ] **Run** them; see each fail.
- [ ] **Implement**; run the receiver unit tests and both boards' receiver suites green.
- [ ] **Commit.**

### T5: Each row's event map and the state door (P-EVENTS, A26)

**Files:**
- Modify: `src/receiver/harness-rows.mjs` (`events` on each row, values from the design's table and T1).
- Create: `src/receiver/state-door.mjs`, `bin/board-state.mjs`; add `board-state` to `package.json`'s `bin` and the
  build.
- Test: `test/harness-rows.test.mjs`, `test/state-door.test.mjs`.

**Interfaces:**
- Produces: `meaningOf(harness, eventName) -> 'turn-started' | 'turn-ended' | 'session-ended' | undefined`.
- Produces: `board-state --as <id> --harness <name> [--session <id>] [--event <name>]`, reading the event on standard
  input as the row's other doors do (`--event` for a harness whose event name is not in its input, as pi's extension
  gives it); exit 0 with `{ "state", "since" }`, exit 1 with a reason on a refusal, never 2.
- Produces: the turn's lease renewed by the events the design's P-DECIDE table names for each row.

- [ ] **Write the failing cases:** for each row, each mapped event through the door writes its meaning, and an unmapped
      event writes nothing; `the receiver's own event door writes turn-started where the row maps its event`, so no
      event runs two commands.
- [ ] **Run**; see them fail. **Implement**; run green with the quick gate.
- [ ] **Commit.**

### T6: The undeliverable fact (P-UNDELIVERABLE)

**Files:**
- Modify: `src/records.mjs` (a fourth kind whose record carries `state` and `since`), `src/forwarder/decisions.mjs`
  where facts are made, `src/recorder/rows.mjs`, `src/recorder/view.mjs`, `src/recorder/spans.mjs`, the `facts`
  answer in both adapters.
- Test: `test/records.test.mjs`, `test/recorder-view.test.mjs`, `test/recorder-spans.test.mjs`, `test/contract/a4-read.mjs`.

**Interfaces:**
- Produces: `newFact({ fact: 'undeliverable', about, by, at, state, since })`; the record shape per kind, so another
  kind carrying `state` is refused `bad-record`.
- Produces: `facts(...)` giving `{ undeliverable: { at, state, since } }` beside the other times.
- Produces: the view's facts table with nullable `state` and `since`; an old view handled as the README states.

- [ ] **Write the failing cases:** `an undeliverable fact round-trips with its state and since`; `a read fact carrying
      state is refused`; `facts shows a read after an undeliverable, both`; `the view keeps the state and since`; `a
      span carries the undeliverable fact`.
- [ ] **Run**; see them fail. **Implement**; run green.
- [ ] **Commit.**

### T7: The forwarder writes it (P-DECIDE, A24)

**Files:**
- Create: `src/forwarder/undeliverable.mjs` — the pure rule.
- Modify: `src/forwarder/run.mjs` and each board's forwarding pass; `src/config.mjs` for `leases.undeliverable`
  (default 300000).
- Test: `test/undeliverable.test.mjs`, `test/contract/a24-undeliverable.mjs` on both boards.

**Interfaces:**
- Consumes: T3's `memberState`, the wake record's hand-overs, T6's fact.
- Produces: `undeliverableNow({ message, handedAt?, state, now, bound }) -> { state, since } | undefined`.

- [ ] **Write the failing unit cases** over values written by hand: deaf and offline past the bound write it;
      working never does; listening only for a message handed to the current run and unread; the bound counts from
      the latest of delivery, the state's since and the hand-over; a read or an earlier undeliverable means none.
- [ ] **Write the failing contract cases**, on both boards: `a message to a member whose receiver ended outside a turn
      gets one undeliverable after the bound`; `a message read before the bound gets none`; `a second pass writes no
      second`; `a message read between the forwarder's state read and its append gets none`.
- [ ] **Run**; see them fail. **Implement**; run the unit file and both boards' suites green.
- [ ] **Commit.**

### T8: The forwarder stays while a message waits for its outcome (A25)

**Needs** `forwarder-on-demand` on `main`. Merge `main` into the branch first, resolving conflicts as ordinary merge
work.

**Files:** the idle rule `forwarder-on-demand` adds, wherever it lands; a local integration case.

- [ ] **Write the failing integration case:** `a local forwarder past its idle spell with an unread message to a deaf
      member keeps forwarding until the undeliverable fact is written, then ends`.
- [ ] **Run**; see it fail. **Implement** the pass's idle count treating such a message as work; run green.
- [ ] **Commit.**

### T9: One built door per harness (P-DOORS, A27, A28, A31)

**Files:**
- Create: `plugins/claude/` (hooks for the receiver and `board-state`), `plugins/pi/agent-board.ts` or `.mjs` (the
  extension, in whatever form pi loads, per T1's M4), `plugins/codex/` (hooks, per M2).
- Modify: `plugins/agy/hooks.json` (the turn events), `scripts/build.mjs` (each door into `dist/`), the stand-ins in
  `test/harness/` to load the built doors, a stand-in pi host that loads the extension.
- Test: `test/build.test.mjs`, `test/contract/a6-rows.mjs`, a door test per harness.

- [ ] **Write the failing cases:** `check:dist fails where a door is stale`; for each door, `without BOARD_MEMBER it
      touches no board` and `with a board refusal it answers its harness's valid shape`; `the stand-in pi host loading
      the built extension is woken, marks read and writes its turn events`; for each row's stand-in, `a wake landing
      mid-turn leaves the member working until the turn ends and listening after`.
- [ ] **Run**; see them fail. **Implement**; run green, then `node --run build` and `node --run check:dist`.
- [ ] **Commit.**

### T10: The second wake path, built or dropped (P-SECOND-WAKE)

- [ ] **Decide from M5.** Where no harness showed a command reaching a session its receiver could not, record that in
      the journal and drop the part; commit and stop here.
- [ ] **Otherwise write the failing cases:** `the forwarder runs the configured wake once before writing an
      undeliverable fact`; `a wake command that fails still lets the fact be written`; `no configured wake runs nothing`.
- [ ] **Run**; see them fail. **Implement** in the forwarder's pass and `src/config.mjs`; run green.
- [ ] **Commit.**

### T11: Seen against real sessions (P-REAL, A29, A31)

**Needs the owner's leave** as T1 does.

**Files:** Create `probes/sessions.mjs`. Results go into the journal as one table, harness by scenario.

- [ ] **Write the probe:** it installs the built door of the harness it is given into a scratch folder, runs a real
      session in a terminal multiplexer pane against a board in a temporary folder, drives the scenario, waits for the
      post's outcome fact, prints what it saw, and exits 0 where the outcome is the one the design's P-REAL table
      expects. It removes what it made and stops what it started, whatever the outcome.
- [ ] **Run** every scenario each harness offers, once; record each result, and each scenario a harness does not offer
      as not offered.
- [ ] **A scenario that fails** is fixed (a case in the suites first, as for any defect) and run again, or goes to the
      owner as the decision to declare that harness unsupported.
- [ ] **Commit** the probe and the journal's table.

### T12: The documents

**Files:** `README.md`, `TECH_DEBT.md`, `TESTING.md` where a gate changed.

- [ ] **README:** member state and `board state`; the undeliverable fact in `facts` and the view; `leases.undeliverable`;
      each harness's door and how it is installed, pi's in place of the extension the integrator wrote; the wake path
      where T10 built it.
- [ ] **TECH_DEBT:** each deafness entry now says the post ends undeliverable; the failed hand-over entry loses its
      Codex case; the Codex reads entry is removed or rewritten from T11's result; entries T11 closed are removed.
- [ ] **Run** `node --run check:docs`; expect exit 0. **Commit.**

### T13: The record, last

Follows the record half of the ship procedure the effort's brief names.

- [ ] **Merge `main`** into the branch; resolve conflicts on the branch.
- [ ] **Move** this design and plan to `specs/done/` (`git add specs`), and fix their links and the journal's.
- [ ] **Remove** ROADMAP.md's "A session the board cannot wake is never silent" and "pi as a shipped harness".
- [ ] **Write** EFFORTS.md's `### never-silent — <date>` entry: prose on what the effort delivered and what it learned,
      linking design, plan and journal.
- [ ] **Review** CHART.md for `never-silent` (`reviewed_for`, and its bullets where the build changed them).
- [ ] **Run** the quick gate; expect exit 0. **Commit**, and leave the branch ready to merge.
