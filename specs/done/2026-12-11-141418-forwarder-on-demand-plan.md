# The forwarder starts on demand: plan

**Goal:** on a local board, any board command that finds no forwarder running starts one, a lock keeps it to one per
board, and it ends after an idle spell. A NATS board's forwarder stays under the installation's supervisor, and the
README shows how.

**Design:** [`2026-12-11-141418-forwarder-on-demand-design.md`](2026-12-11-141418-forwarder-on-demand-design.md). Its
section 3 holds the parts and section 4 the criteria F1–F14; this plan restates neither. Section 5 lists what is left
to the builder.

**Journal:** [`.journals/2026-12-11-141418-forwarder-on-demand.md`](../../.journals/2026-12-11-141418-forwarder-on-demand.md).

## Implementation handoff

- **Branch:** `implement/forwarder-on-demand`, merging into `main`, left at `625d6dda20ee9471bfeb354aaf4bb2f595052b38`; `main` at `cb85394` merged in before the first batch.
- **Batches:** B1 = T1–T2, B2 = T3, B3 = T4, then T5 by the orchestrator.
- **Gates:** the brief's quick gate while building, targeted with `-- ARGS`; the integration suites a task touches
  run on their own; the full gate once a batch is complete.

**Stack:** as the package has it: Node 24 ESM, `node --test`, `node:sqlite`, esbuild for `dist/`.

## Constraints on every task

- The submission core (`src/forwarder/submission.mjs`) and the outcomes a post or a read answer do not change.
- NATS doors start nothing.
- Every case leaves no forwarder process running when its file ends, including one a command started detached.
- No switch, setting or environment variable exists only so tests can stop a forwarder starting.
- Tests follow `TESTING.md`: outcomes, never durations; the injected clock only; each new case seen failing before
  its code, and one break pass by hand at the end of each batch for any test not seen failing.
- A source file is at most 400 lines.

## Review focus

Conditions the criteria do not name, most likely to bite first:

- A board folder that does not exist yet, made by the first command: that command's user owns it and starts the
  forwarder.
- A command run through a linked install (`npm i -g`), where the running entry is a symbolic link: the `board`
  entry it spawns is found beside the link's target.
- A board shared by commands of several users where the owner's supervised forwarder is restarting: a member's post
  is answered `queued`, and no process of the member's user is left trying to forward.
- A forwarder whose grants table has a fault and that nobody watches: the fault is in its output file.
- A forwarder that fails to start every time (unwritable folder): commands do not spawn one per poll slice while a
  post waits; each wait starts at most one attempt per lease slice.

## Tasks

| Done | Task | Delivers | Criteria |
| --- | --- | --- | --- |
| [x] | T1 | The claim lock and the lease written under it: `take` and `renew` in `src/local/forwarder-record.mjs` write only while holding the lock and only where no other holder's record is live; a renewal that finds another holder live ends the run (`runForwarding`'s `renew`/`outlives`). The current check-then-write race closes. A local forwarder waiting on a record another connection holds renews its lease (design, "Calls settled in planning"); NATS is unchanged. Its claim cases are run inside a `node:24-slim` container and the result recorded in the journal. | F3 (unit), F4, F5, F12 |
| [x] | T2 | The idle spell: the `idle` lease in `src/timing.mjs` (default 300,000 ms, settable under `leases`), counted in `runForwarding` by passes that took no request; ending idle releases the lease, looks at the outboxes once more and claims again where that look takes a request; and `board forward --idle <ms>` in its form, `--help` and the README's table. | F6, F14 |
| [x] | T3 | The starter and the local door: `ensure` (a new module under `src/local/`) spawning `board forward` detached from the `board` entry beside the running command, with its output to a bounded file in the board folder; called when a local-board command opens the board and from the local submission door's `forwarderLive`. Includes the test fixture that ends started forwarders, and the rework of local cases that queue a request with no forwarder to reach that state by F9's real cause. | F1, F2, F3, F7, F8, F9, F10 |
| [x] | T4 | The README: the local recipe without a forward step; who starts the forwarder; for a board whose members run as several users, the owner's forwarder started when a request lands, by a systemd `.path` unit and a launchd `WatchPaths` job on the members' outboxes running `board forward --idle`, the launchd job run for real against a real `board post` and the result recorded in the journal; the residual of a request written in a forwarder's last instant in `TECH_DEBT.md`; the NATS setup's step 5 as a systemd unit and a launchd job, each with the signing key on standard input from a file; the `queued: "no-forwarder"` wording in the table and in `src/subcommands.mjs`. `check:docs` extended where it does not yet check a supervisor or path-watcher example's command line. | F11, F13 |
| [x] | T5 | The record: `EFFORTS.md` entry, `CHART.md` reviewed for `forwarder-on-demand`, the roadmap entry "The forwarder starts on demand" removed, the journal's closing entry, this design and plan moved to `specs/done/`, per the ship procedure's record half. | — |
