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

Opened brainstorming with the project owner on the primary shape choice for listing threads between agents (unified reader view vs per-member `--of`).

## 2026-12-29 — Design decisions

- **Owner's pick on cross-agent threads:** One unified listing on `board threads --as <reader>` of every thread the reader may see (`mayShow`), newest first, paginated, with an optional `--of <member>` filter to one member.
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

## 2026-12-29 — Review R1 incorporated

Fresh Reviewer R1 surfaced 9 findings; all 9 were verified and incorporated:
1. **NATS grants payload leak:** Keep `thread.=.grants` forwarder-only; publish a content-free marker `thread.=.meta-rev` whenever `thread.=.grants` or `retirements` changes, and grant members `DIRECT.GET` only on that marker.
2. **Local reusable-entry soundness:** Only classify a thread as reusable when *exactly one* non-emptied candidate `M` has an entry for it and `M` has full visibility (`M === reader || (mayRead && mayReadInbox)`). Two or more non-emptied candidates always go to `needs-compute`.
3. **`--of` leak & `total` accuracy:** Verify `of ∈ participants` on every candidate (reusable and computed) before paging or counting `total`; on NATS with `--open --of`, scan all matching open entries (even when `limit === 0`) and skip `StandIn` entries cleanly.
4. **NATS `post --timeout` bound:** Leave `patienceOf` for `recordsItsEnd` (`finishingStop`); bound NATS request waits / `reasking` in `board-client.mjs` / `request-slots.mjs` by `timing.deadline` when finite (keeping `reachedForOneLook` and `LEAST_PULL_MS` untouched).
5. **`turn-door.mjs` party assumption:** Removed nonexistent `src/turns/` `port.threads` edit; added `to.equals(member)` guard in `latestFrom` (`src/turn-door.mjs:162`).
6. **NATS `board thread` directional filters & concurrency:** Split `ofMemberInThread` into `toMemberInThread` / `fromMemberInThread` filtered against `client.permissions`; bound fallback listing concurrency to `<= VIEWS - 1`. Corrected JWT overhead estimate to 8 lines (~900 B) per full-visibility member.
7. **Retirements in `revision` & NATS tombstone check:** Include `grants.retired` in local `readerGrantsDigest` and retirements in NATS `thread.=.meta-rev`; validate `publishedListFor(client)` (rejecting `not-granted` tombstones) before comparing `ifChanged`.
8. **Local `afterOpening` per-stage state:** Track `checked`, `formed`, and `started` independently; `launched()` awaits `starter.launched()` only when `started` was invoked.
9. **Wiring details:** Include `src/nats/pass-plan.mjs` for passing `grants` to `publishThreads`; use `break` (not `return`) on empty facts in `threadsPublished` so grants reconciliation always runs; have `answerOfListing` pass `{ unchanged: true, revision }` through without adding `means`.

## 2026-12-29 — Review R2 incorporated

Fresh Reviewer R2 surfaced 7 concrete findings; all 7 were verified and incorporated:
1. **NATS `post --timeout` scoping:** Cap per-request waits, `reasking`, `writeOnce`, and `lastMessages` (`requestStored`) only when `timing.deadline < Infinity && !recordsItsEnd`, leaving `askingOnce`/`stateConsumer`/`pullOne` (used by `take`) and `finishingStop` (`board-read`) untouched.
2. **Local `needs-compute` record ordering:** Expose each fact's `place` (`seq`) from `publishedMessage` in `src/local/view-answers.mjs` so `local/threads.mjs` sorts all posts and facts by `place` before calling `threadFor`.
3. **Local/NATS `finished` parity after moving own post out:** `threadFor` returns `finished: false` whenever `!posts.some((post) => isPartyTo(reader, post))`, making A72 unconditionally true on both boards.
4. **NATS `thread(client, id)` `maySee` & `StandIn` fallback:** Extract pure `mayShowUnder(permissions, address)` and `threadIndexFilters(permissions, thread, participants?)` into `src/nats/permissions.mjs`; pass `mayShowUnder` to `threadShown` and treat `isStandIn(entry)` the same as `entry === undefined`.
5. **NATS grants reconciliation paging & early return:** Page directional single-subject filters (`fromMemberInThread('*', target)` for `read` diffs, `toMemberInThread('*', target)` for `inbox` diffs) with `client.page`, and return without updating `thread.=.grants` / `thread.=.meta-rev` if `threadPublished` returns `false`.
6. **NATS `--of` pagination lookahead:** Scan until `limit + 1` matching entries are found (when `!asked.counted`) so `next` is emitted if and only if another matching thread follows.
7. **Codebase alignment:** Guard `queued === undefined && pending === undefined` in `answerAboutPost` (`src/turn-door.mjs`), update `postMessage` JSDoc in `src/adapter.mjs`, and reference the repo's exact existing test filenames in the plan.

## 2026-12-29 — Review R3 incorporated

Fresh Reviewer R3 surfaced 6 concrete findings; all 6 were verified and incorporated:
1. **NATS grants-fault preservation in facts loop:** Only pass non-participant `existingReaders` for emptying when `areReadWhole(grants)` is true, so a transient grants fault during normal fact publishing never strips observer entries.
2. **Local `needs-compute` thread-level facts:** Read `msg.post()` only where `mayShow(grants, reader, msg.address)` (omitting unreadable records like `entriesOf`), while still reading thread-level facts (`placed`, `finished`, `reopened`) from `views.message(id)`'s log and post-level facts for visible posts, all sorted by `place`.
3. **NATS `threadPublished` `recordedAt = 0` guard:** Guard staleness retry with `recordedAt > 0 && isWhole && records.every(...)` so empty `records` during grants reconciliation does not retry 8x and abort.
4. **Pure walk for NATS `--of` pagination + `limit === 0`:** Put the batched `--of` scan/pagination decision in a pure walk (`src/walk.mjs`) in `src/thread-listing.mjs` (unit-tested in `test/thread-listing.test.mjs`); when `!asked.counted && asked.limit === 0`, return `{ given: [], next: undefined }` with no scan.
5. **NATS reconnect deadline & `board-read` accuracy:** Acknowledge that `board-read` (`!recordsItsEnd`) also uses the deadline clamp (verified to still yield `kept` on a hanging server), and bound reconnect `open()` in `src/nats/reconnecting.mjs` by `timing.deadline` when `!recordsItsEnd`.
6. **Plan/test details:** Add `src/nats/published-keys.mjs` to T5 (`publish` returns whether any key changed); add a whitespace-only head post in `test/answer-version.test.mjs` so `firstLine?:text` is guarded as optional; extend `test/flows/owner-threads.flow.mjs` in T8.

## 2026-12-29 — Review R4 incorporated

Fresh Reviewer R4 surfaced 3 concrete fault-safety findings; all 3 were verified and incorporated:
1. **NATS `entriesOf` participant preservation:** Use `maySee = (post) => isPartyTo(member, post) || mayShow(grants, member, post)` when `grants` is given so a grants fault or per-member conflict never strips a participant's own thread entries.
2. **NATS `reconnecting.mjs` `close()` past deadline:** When reconnect `open()` is bounded by `timing.deadline` (`!recordsItsEnd`), `close()` also treats `isOver(untilReached.deadline)` as `isGivenUp` even when `wasReached` is `true`, so `ended()` never blocks on an abandoned reconnect.
3. **NATS grants reconciliation write order:** Write `SUBJECTS.threadsMetaRev` *before* `SUBJECTS.threadsGrants` (after all `threadPublished` calls succeed) so a crash between the two can never stall `--if-changed`.

## 2026-12-29 — Review R5 incorporated

Fresh Reviewer R5 surfaced 5 concrete findings; all 5 were verified and incorporated:
1. **NATS retirement crash-safety:** Store `{ members, retired }` in `SUBJECTS.threadsGrants` and diff `retired` inside `threadsPublished` (writing `threadsMetaRev` before `threadsGrants`), removing the `published-keys.mjs` change and closing the crash window on retirements.
2. **NATS `board thread` immediate own posts:** Always union `client.member` into `participants` passed to `threadIndexFilters` (`[...entry.participants, client.member]`).
3. **NATS `askedAgain` absolute `deadline`:** Support absolute `deadline` in `src/nats/asking-again.mjs` (failing fast when `clock.now() >= deadline`) and compute per-request `timeout = Math.max(1, Math.min(requestWait, deadline - given.now()))` dynamically in `reasking`, `writeOnce`, and `lastMessages`.
4. **Local `publishedMessage` raw facts:** Expose lazy raw covered fact entries (`{ kind, record, place }[]`) on `publishedMessage` so `local/threads.mjs` reads raw `Post | Fact | RecurringFact` records in `place` order and omits individual `unreadableMessage` records without changing `facts()`/`log()`.
5. **Plan/roadmap alignment:** Add `src/nats/member-lists.mjs` (`publishedListWithSeq`) to T5; in T10, preserve the two deferred `Later` items (leaving a thread, text search) in `FUTURE_IDEAS.md` when removing the shipped `ROADMAP.md` section.

## 2026-12-29 — Review R6 incorporated

Fresh Reviewer R6 surfaced 5 concrete findings; all 5 were verified and incorporated:
1. **Existing integration tests affected by `P-POST-BOUND` / `P-QUIET-READ`:** Added `test/local-started-forwarder-deadline.integration.mjs` (update `queued === 'time-limit'` to `pending === true`) to T2, and updated T3 + Design §4 to cover all six affected tests in `test/local-started-forwarder.integration.mjs` plus `forwarderStartedAndFailed` in `test/local-damaged-record.integration.mjs`.
2. **Local `needs-compute` `ViewNotRead` parity & `--of` narrowing:** Wrap `needs-compute` computation in `unlessTheViewsCannotBeRead(..., threadStandIn(id))`; narrow candidate thread IDs by `views.threadEntries(of)` *after* collecting `entriesByMember` across all granted members `{ reader } ∪ mayRead ∪ mayReadInbox`.
3. **NATS grants reconciliation edge cases:** Treat absent/unreadable `SUBJECTS.threadsGrants` as `{ members: {}, retired: {} }` (self-healing), and filter `entry.subject !== undefined` before calling `SUBJECTS.memberIn`.
4. **NATS `filteredPageWalk` emptied entries & `--open --limit 0`:** Skip both `undefined` and `StandIn` entries; on `asked.counted && asked.limit === 0`, scan all matching open entries for `total`, emit `given: []` and `next: undefined`, and pass matched labels/total into `listingGiven`.
5. **NATS `permissionsFor` dedup & `BOARD_FORM` tests:** Replace `...SUBJECTS.ofMemberInThread('*', member)` with the directional `inboxes`/`sources` filters (no duplicate lines); list the actual form tests (`test/stored-records-form.test.mjs`, `test/nats-record-form.test.mjs`, `test/local-board-form.integration.mjs`).

## 2026-12-29 — Review R7 incorporated

Fresh Reviewer R7 surfaced 5 concrete findings plus one naming alignment; all were verified and incorporated:
1. **NATS `!areReadWhole(grants)` simplification:** Return early from `threadsPublished` when `!areReadWhole(grants)` (advancing neither `threadsFollowed` nor `threadsGrants`), eliminating both observer-entry stripping and permanently missed/stale observer threads during transient grants faults.
2. **Local `address === undefined` guard:** Use `isShownTo(grants, reader, address)` (guarding `address !== undefined`) in `local/threads.mjs` for both `needs-compute` and `threadGiven`.
3. **NATS reconciliation fault isolation:** Call `publishedPastFaults(client, thread, 0, ...)` instead of bare `threadPublished` during grants reconciliation so one damaged thread never traps reconciliation in an infinite retry loop.
4. **NATS `threadsMetaRev` write method:** Specify `client.writeAfter(SUBJECTS.threadsMetaRev, '', { of: SUBJECTS.threadsMetaRev, after: metaSeq })` (reading `metaSeq` first, returning early on `undefined`).
5. **NATS `reconnecting.mjs` `boundReconnects` option:** Gate both reconnect `open()` bounding and `close()`'s `wasReached && isOver(untilReached.deadline)` check on `boundReconnects: !recordsItsEnd` so `board-receive --timeout` (`recordsItsEnd === true`) is unaffected.
6. **Naming alignment:** Renamed `localVisibleThreads` to `classifyLocalCandidates` in the design to match the plan.

## 2026-12-29 — Review R8 incorporated

Fresh Reviewer R8 surfaced 2 concrete findings (plus 1 `StandIn` guard hygiene note); all were verified and incorporated:
1. **Local `needs-compute` `ViewNotRead` fallback label:** Emit `threadStandIn(id)` only after at least one post in `id` is confirmed visible via `isShownTo` (omitting `id` otherwise so one-sided grants never leak an ungranted thread), using a fallback `ThreadLabel` (`place` = max candidate `place`, `state: 'open'`, `unread: false`, `kind: 'conversation'`, `project: '='`, `effort: '='`) for `pageOf`/`totalOf` and excluding `StandIn`s when `--of` is given.
2. **NATS `entriesToWrite` & `existingReaders` parsing:** Guard `one.subject !== undefined` in `entriesToWrite` as well, and parse `existingReaders` via `readOr(..., () => MemberId.parse(SUBJECTS.memberIn(entry.subject)), sayFault)` so `entriesOf` receives `MemberId` instances and corrupt subjects never crash `threadPublished`.
3. **T6 `StandIn` guard:** Use optional chaining `post.from?.equals(...)` / `post.to?.equals(...)` in `board ask` and `latestFrom`.

## 2026-12-29 — Review R9 incorporated

Fresh Reviewer R9 surfaced 4 concrete findings; all 4 were verified and incorporated:
1. **NATS `threadRevision` board identity:** Include `server` and the `.time` timestamps already returned by `lastOn` (`followedAt`, `metaAt`, `addressableAt`) in NATS `threadRevision` at zero extra request cost so different or recreated NATS boards never collide on `--if-changed` (A75).
2. **Local `needs-compute` head-post log & visibility order:** Check `isShownTo` across `views.postsEverIn(id)` before deciding `ViewNotRead` stand-in vs omit, and inspect `record.fact` (`placed`, `finished`, `reopened`) on numbered log entries of `views.message(id)` (since `file.kind` is the numeric log index).
3. **NATS `board-client.mjs` `writing` deadline wrapper:** Wrap `nc` for `writing = jetstream(...)` with a dynamic per-call deadline clamp when `timing.deadline < Infinity && !recordsItsEnd`, and pass `{ clock: given, deadline: timing.deadline }` to `writeOnce`'s `askedAgain`.
4. **NATS `entriesToWrite` dead `emptied` entries:** Skip writing an `emptied` entry when `ofTheMember.length === 0` (still writing `emptied` and deleting superseded entries whenever the reader previously held an entry).

## 2026-12-29 — Stopping the R1–R9 fix loop: root-cause grouping & simpler shapes

Grouping R1–R9 findings by mechanism shows three repeating clusters:

1. **NATS per-reader `THREADS` sync with grants & retirements (R1, R3, R4, R5, R6, R7, R8, R9 — 12 findings):**
   - *Root cause:* Derived state (`THREADS`) depended on two authorities (`STREAM` + `grants`), maintained by two separate loops (facts loop + incremental `grantsVisibilityDiff` reconciliation + separate `thread.=.meta-rev` marker).
   - *Simpler shape:* ONE loop (`threadsPublished`), ONE public cursor (`thread.=`), ONE forwarder-only hash (`thread.=.grants` = SHA-256 of `{ read, inbox, retired }`). When `areReadWhole(grants)` and the hash changed, reset `through = 0` so the single existing facts loop republishes affected threads and advances `thread.=`. Eliminates `grantsVisibilityDiff`, directional reconciliation paging, `recordedAt = 0`, `thread.=.meta-rev`, and crash-order windows. Trade-off: editing a grants table re-walks `STREAM` once (rare; NATS grants edits already require re-issuing credentials).
   - *Alternative weighed:* No per-reader index on NATS (compute at read time from `STREAM`). Costs O(total messages of granted agents) or O(agents) consumers per `board threads`, which breaks on 200-agent boards (`VIEWS = 4`).

2. **Local reusing another member's thread entry vs computing `threadFor` (R1, R2, R3, R6, R7, R8, R9 — 8 findings):**
   - *Root cause:* Two code paths for the same thing — a reuse heuristic (`classifyLocalCandidates`) trying to reuse another member's `views/threads/<M>` entry beside a `needs-compute` path.
   - *Simpler shape:* ONE path for any reader with `read`/`inbox` grants — `views.threadEntries(M)` supplies only candidate thread IDs, and every candidate is computed by `threadFor` from `views.postsEverIn(id)` (readers with no cross-agent grants keep their own `views.threadEntries(reader)` path unchanged). Eliminates `classifyLocalCandidates` and every reuse/leak/`ViewNotRead`-mismatch edge case. Trade-off: local cross-agent `board threads` reads candidate threads from local disk when `revision` changed (zero reads when `--if-changed` matches).

3. **NATS `post --timeout` deadline clamping across multiple call sites (R1, R2, R3, R4, R5, R7, R9 — 7 findings):**
   - *Root cause:* Four call sites (`reasking`, `writing`, `lastMessages`, `reconnecting`) each independently managed timeouts.
   - *Simpler shape:* ONE deadline-bounded `nc` wrapper (`boundedConnection`) clamping every `nc.request` dynamically by `deadline - clock.now()` and failing fast past `deadline`, shared by `jsm`, `js`, `writing`, and `requestStored` whenever `deadline < Infinity && !recordsItsEnd` (leaving `take` on raw `nc` and `finishingStop` on `patienceOf`), plus `boundReconnects: !recordsItsEnd` in `reconnecting.mjs`. No trade-off; strictly simpler.

Putting the trade-offs of (1) and (2) to the project owner before rewriting the design and plan.

## 2026-12-29 — Owner picked option 1; simplified design & plan rewritten

Project owner picked option 1 (simplify both local and NATS to single-path designs) and asked us to verify that keeping local readers without cross-agent grants on `views.threadEntries(reader)` is not the same split by another name.

Check:
- The old split was *per-thread inside a cross-agent reader* (mixing reused entries of other members with computed threads in the same listing), creating seams around candidate counting, `emptied` entries, `--of` narrowing order, `finished` parity, and `ViewNotRead` labels.
- The new split is *per-reader*: when a reader has no `read`/`inbox` grants, `mayShow(grants, reader, post)` is identical to `isPartyTo(reader, post)` for every post on the board, so `views.threadEntries(reader)` is already the exact output of `threadFor(reader, ...)` and never touches another member's entries. When a reader has any `read`/`inbox` grant, every candidate thread goes uniformly through one `threadFor` path. A unit/integration parity check confirms both paths agree identically for a reader with no cross-agent grants.

Rewrote design and plan cleanly on the simplified single-path architecture:
- **Local:** Single `threadFor` path for cross-agent readers; `classifyLocalCandidates` removed.
- **NATS:** Single `threadsPublished` loop with one public cursor (`thread.=`) and one forwarder-only SHA-256 hash (`thread.=.grants` of `{ members, retired }`); resetting `through = 0` on hash change eliminates `grantsVisibilityDiff`, directional reconciliation paging, `recordedAt = 0`, and `thread.=.meta-rev`. NATS `--if-changed` drops to 2 direct gets (`thread.=` + `publishedListWithSeq`).
- **NATS `post --timeout`:** One `boundedConnection` wrapper around `nc.request` in `board-client.mjs` shared by `jsm`, `js`, `writing`, and `requestStored` when `deadline < Infinity && !recordsItsEnd`, plus `boundReconnects: !recordsItsEnd` in `reconnecting.mjs`.

## 2026-12-29 — Final review on simplified design incorporated

Fresh reviewer on `9656726` confirmed the simplified single-path architecture is clean across access control, `ANSWER_VERSION = 1`, pagination/parity, local quiet reads, reach beyond the diff, and `TESTING.md`, and noted 3 surgical fixes:
1. `boundedConnection` wraps both `nc.request` (`opts.timeout`) and `nc.requestStored` (`opts.within`), passed into `pageFrom` and `lastMessages` in `board-client.mjs` with `deadline` in `askedFor`.
2. `reconnecting.mjs` `open()` short-circuits `isOpen()` (`closed || isOpen() || (wasReached && !boundReconnects)`) so `firstReached` bounds only initial connects and actual reconnects.
3. `threadsPublished` explicitly `break`s on `facts.length === 0` while `return`ing early on `!publishedPastFaults(...)` or `revision === undefined` so `thread.=.grants` is never advanced after an incomplete re-walk.

## 2026-12-29 — Effort closed

- **What shipped:** Cross-agent `board threads` and `board thread` (with `--of <id>`, `firstLine`, `revision`, and `--if-changed <token>`), `BOARD_FORM = '9-owner-reads'`, optional `--timeout <ms>` on `board post` returning `{ version: 1, id, pending: true, means }` without changing `ANSWER_VERSION = 1` or the closed `queued` set, three-tier local `afterOpening` so reads start no forwarder and create no absent folder, and stated `0.N.x` / `0.x` / `1.x.y` release-line compatibility promises in `docs/cli-reference.md` and `README.md`.
- **What went wrong getting there:** Early design rounds accumulated three multi-path heuristics (local entry reuse, NATS incremental grants diffing, and scattered NATS timeout clamps) that produced repeating review findings across R1–R9 until we grouped the root causes and replaced all three with single-path designs. During implementation, minor snags (`no-restricted-syntax` on `.timeout` reads, non-async `boundedConnection` methods, `writeAfter` stubbing in `test/nats-pass.test.mjs`, and `noThread` import location) were caught and fixed immediately by the quick gate.
- **What was recorded for later, and where:** The two deferred items from the roadmap entry — leaving a thread and searching messages by text — were moved to `FUTURE_IDEAS.md`.
