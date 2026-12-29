# Release 0.3.0

Preparing `v0.3.0` on the branch, covering everything merged since `v0.2.0` (`bf2ff85`). No tag is created or pushed
here; tagging and publishing wait on the owner's approval after the merge to `main`.

## 2026-12-29 — Version bump, lockfile check, and release record

**How earlier releases were cut.** `v0.1.0`, `v0.1.1`, and `v0.2.0` recorded the package version in `package.json` and
`package-lock.json` (both top-level and `packages[""]`), kept the release record in `EFFORTS.md` with no separate
`CHANGELOG.md`, committed the rebuilt `dist/` tree alongside source changes, and marked the release commit with an
annotated git tag (`v<version>`). None of the plugin manifests under `plugins/` declare a version field.

**Version and lockfile.** Bumped `package.json` and `package-lock.json` from `0.2.0` to `0.3.0`. While inspecting
`package-lock.json`, found that `packages[""].bin` still listed only the four binaries from `v0.2.0` (`board`,
`board-read`, `board-receive`, `board-recorder`) and omitted `board-agy-hook`, `board-state`, and `board-turn` that
were added to `package.json` later. Updated `packages[""].bin` to match `package.json`, verified `npm ci`, and rebuilt
`dist/` with `node --run build` (`node --run check:dist` passed with no diff in `dist/`).

**Documentation review.** Checked `README.md`, `docs/cli-reference.md`, `docs/local-and-nats.md`, `docs/harnesses.md`,
`docs/owner-conversations.md`, `docs/recorder-and-views.md`, `HARNESSES.md`, `KNOWN_LIMITATIONS.md`, and `CHART.md`
against `v0.3.0`. `docs/cli-reference.md` already covers `"version": 1` on every `board` answer, `board keep` refusing
unversioned credentials (`bad-credential`), stopping forwarders before upgrading, starting boards anew from `v0.2.0`
or earlier (`bad-record`), and rebuilding recorder views (`bad-view`). `docs/harnesses.md` and `docs/local-and-nats.md`
already match the shipped plugins, agy's continuous receiver asking, and NATS `max_control_line` guidance. `node --run
check:docs` passes.

## 2026-12-29 — Effort closed

- **What shipped:** `package.json` and `package-lock.json` set to `0.3.0` (with `packages[""].bin` brought into sync
  with `package.json`), `dist/` rebuilt and verified against source, `CHART.md` reviewed for `release-0-3-0`, and
  `EFFORTS.md` updated with the `v0.3.0` release record and upgrade steps from `v0.2.0`.
- **What went wrong getting there:** Nothing failed. The only discrepancy found was the three missing binary entries in
  `package-lock.json`'s `packages[""].bin`, fixed alongside the version bump.
- **What was recorded for later, and where:** Nothing new. Existing follow-up items remain in `ROADMAP.md`,
  `TODOS.md`, `TECH_DEBT.md`, and `KNOWN_LIMITATIONS.md`.

## After the merge

- Create the annotated tag `v0.3.0` on the merged `main` commit and push `v0.3.0` to `origin` once the owner approves.
- Optionally create a GitHub Release for `v0.3.0` or publish `@ebbe-brandstrup/agent-board@0.3.0` to npm if the owner
  wants either.
