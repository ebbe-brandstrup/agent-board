# owner-reads — journal

Effort: Design what a program that reads the board for its owner needs (`ROADMAP.md`: "A program can show its owner every conversation on the board").
Branch: `implement/owner-reads`
Phase: `planning`

## 2026-12-29 — Initial recon

Read the current implementation across the six items in the ROADMAP entry:

1. **Threads between agents:** `src/threads.mjs` (`threadFor`), `src/thread-listing.mjs` (`entriesOf`), `src/thread-answers.mjs` (`threadShown`), `src/local/threads.mjs`, `src/nats/threads.mjs`, and `src/nats/permissions.mjs` all scope threads strictly to posts where `reader` is `from` or `to`. `grants.mjs` already has `read` (sent posts) and `inbox` (received posts) with `mayShow(grants, reader, message)`.
2. **What each thread is about:** `Thread` carries `{ id, project?, effort?, first, last, lastFrom, unread, finished, filings, kind, participants }` — no preview, first line, or title. Adding one to thread entries changes what the board stores (`BOARD_FORM`), while adding a field to `threads` output stays within `ANSWER_VERSION = 1`.
3. **Whether anything changed:** Local views already have a monotonic publication mark (`views/mark` with `commit` and `token`); NATS has `THREADS` cursor (`thread.=`) and stream/KV sequences. No command exposes a cheap "anything changed?" check yet.
4. **What a release keeps:** `ANSWER_VERSION = 1` is already shipped in `v0.3.0` (`src/answer-version.mjs`, `docs/cli-reference.md`, `test/answer-version.test.mjs`). What is not yet stated is the release-line promise (what a minor/patch release keeps for `version`, `BOARD_FORM`, and CLI).
5. **A bound on `post`:** `src/forwarder/submission.mjs` already supports `timing.deadline` and returns `queued: 'time-limit'` internally (used by `board-read`), but `board post` exposes no `--timeout <ms>`. Contract conflict: `queued` is a closed set (`no-forwarder`, `unreachable`) under `ANSWER_VERSION = 1` — adding a third value to `queued` would bump `ANSWER_VERSION` to `2`, whereas a separate field (or a different shape) keeps `version: 1`.
6. **A read that starts nothing:** `src/local/board-waits.mjs` (`afterOpening`) calls `starter.ensure()` on every local port operation, including read-only ones (`threads`, `thread`, `members`, `state`, `present`, `show`, `facts`, `posts`, `inbox`).

Opened brainstorming with the captain on the primary shape choice for listing threads between agents (unified reader view vs per-member `--of`).

## 2026-12-29 — Design decisions

- **Captain's pick on cross-agent threads:** One unified listing on `board threads --as <reader>` of every thread the reader may see (`mayShow`), newest first, paginated, with an optional `--of <member>` filter to one member.
- **`unread` and `finished` for threads the reader is not a party to:**
  - `unread` stays "visible messages to `<reader>` that are unread" -> `0` for observed threads. Keeps `ANSWER_VERSION = 1` (always a number) and prevents un-clearable unread counts on `total.unread` (since `<reader>` cannot `board read` another member's messages).
  - `finished` stays "whether `<reader>` marked the thread finished with no own post since" -> `false` for observed threads (since `<reader>` cannot `board finish` a thread it is not a party to). Keeps `ANSWER_VERSION = 1` (always a boolean).
  - `participants` already filters out `<reader>`, so observed threads naturally list all visible participants (`[A, B]`).
  - **Reach beyond the diff:** `board ask` previously called `port.thread(as, ask)` to validate that `<ask>` is a thread `<as>` can file into; it must now check that `<as>` is a party to `<ask>`, otherwise `board-turn` would fail `refuseUnlessMayJoin` at turn end.
- **Storage strategy for cross-agent threads:**
  - Local board preserves its invariant that `views/` is a pure function of `record.sqlite` (independent of `grants`). `local/threads.mjs` reads `grants` live and combines candidate `views.threadEntries(M)` with `threadFor` fallback on one-sided/multi-source threads so ungranted messages are never leaked.
  - NATS board publishes per-reader `thread.<reader>.<label>` entries in `THREADS` (O(1) listing consumers and zero JWT growth for `threads`), tracking a `thread.=.grants` snapshot so grants changes republish affected threads when `areReadWhole(grants)`. `permissionsFor` adds thread-index listing filters for granted `sources` and `inboxes` so `board thread <id>` works on observed threads.
- **What each thread is about:** `firstLine?: string` on `Thread`, computed in `threadFor` from the visible head post's text (first non-empty line, control chars normalized, trimmed, capped at `MAX_SHORT_LINE_LENGTH` = 256 without splitting surrogate pairs). Additive field (`ANSWER_VERSION = 1`), stored in thread entries (`BOARD_FORM = '9-owner-reads'`).
- **Whether anything changed:** `revision` (opaque string) returned by every `board threads` call + `--if-changed <token>` opt-in flag returning `{ version: 1, unchanged: true, revision }` without listing/reading thread entries or creating NATS consumers. Covers board publication + reader's grants (not presence renewals, so idle heartbeats do not invalidate).
- **Bound on `post`:** Optional `[--timeout <ms>]` on `board post`. Timed-out request already on the board returns `{ version: 1, id, pending: true, means }` rather than adding a third value to the closed `queued` set (`no-forwarder`, `unreachable`), keeping `ANSWER_VERSION = 1` and cleanly distinguishing "still being tried" from "queued/stuck". Also bounds NATS `patienceOf` by `timing.deadline` when a timeout is given.
- **A read that starts nothing:** Split local `afterOpening` so only forwarder-needing operations (`post`, `markRead`, `recordInTheLog`, `take`, `nextUnread`) call `starter.ensure()`. Reads and own-record operations (`threads`, `thread`, `members`, `memberState`, `present`, `heartbeat`, `show`, `facts`, `posts`, `inbox`, `records`, etc.) start no forwarder, and pure reads on an absent/empty folder do not create folders or write `form`.
- **What a release keeps:** Stated explicitly in `docs/cli-reference.md` and `README.md` for `0.N.x` patch lines, `0.x` minor lines, and `1.x.y` major lines.
