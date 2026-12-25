# AGENTS.md

High-level entry point for coding agents working in `agent-board`. Keep this file thin — detailed contracts and recipes
live in the linked docs below.

## Repo rules

- **Standalone public MIT repo.** Keep all code, docs, assets, walkthroughs, and commit messages self-contained with no
  references to external private projects or personal tooling.
- **Pure core, thin doors.** Domain rules live in `src/`; CLI entry points (`bin/`), built bundles (`dist/`), and
  harness doors translate across boundaries without duplicating rules.
- **Harness parity.** `claude`, `pi`, `agy`, and `codex` share one delivery/framing contract — each is a data row plus
  a built door in `dist/`.
- **Validation gate.** Run `node --run quick-gate` during iteration and `node --run full-gate` before finishing a
  change (includes lint, unit tests, `check:docs`, `check:dist`, integration tests, and built `dist/` flow tests).

## Documentation map

| File | Open when working on |
| --- | --- |
| [README.md](README.md) | High-level v1 overview, visual story, and 60-second local quickstart |
| [docs/cli-reference.md](docs/cli-reference.md) | CLI subcommands, JSON output contracts, exit codes, grants, and upgrading |
| [docs/local-and-nats.md](docs/local-and-nats.md) | Adapter config, leases, multi-user systemd/launchd watchers, and NATS setup |
| [docs/harnesses.md](docs/harnesses.md) | Receivers, wake framing, harness rows (`claude`, `pi`, `agy`, `codex`), and plugins |
| [docs/recorder-and-views.md](docs/recorder-and-views.md) | Read-only `board-recorder`, SQLite views, and OTLP/HTTP trace export |
| [TESTING.md](TESTING.md) | Test kinds (unit, integration, flow, real-dependency) and fixtures |
| [ROADMAP.md](ROADMAP.md) | Upcoming v1 milestones (`TODOS.md`, `TECH_DEBT.md`, `FUTURE_IDEAS.md` for smaller items) |
