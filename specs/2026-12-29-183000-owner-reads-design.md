# Owner reads: every conversation on the board

**Journal:** [`journal.md`](../efforts/2026-12-29-owner-reads/journal.md), which holds the reasons for each choice below
and the alternatives weighed.

## 1. The problem

A program that shows an owner their board can already list and read the owner's own threads, check member states, and
post replies. It cannot yet show the rest of the board cheaply or whole:

- `board threads` and `board thread` return only messages to or from `--as`, even when the grants give `--as` `read` or
  `inbox` access to other members. `board posts` and `board inbox` give a member's whole history at each read and do not
  paginate threads or deduplicate conversations between agents.
- A thread listing gives no text from the thread, so a viewer must call `board show` once per thread to show what each
  thread is about.
- A viewer polling the board must re-read the whole thread list on every tick to learn that nothing changed.
- `board post` waits with no time limit while a forwarder runs, so a viewer cannot bound how long a post call blocks.
- On a local board, every read (including `board threads` and `board heartbeat`) starts a detached forwarder, so an open
  viewer keeps a forwarder running indefinitely even when nothing is being posted.
- Every `board` answer already carries `"version": 1`, and the CLI reference states when `version` rises, but what a
  release line keeps (for `version`, `BOARD_FORM`, and CLI stability across patch, minor, and major releases) is not
  stated.

**The claims this effort makes true.**

- A reader granted `read` and/or `inbox` on other members lists every thread it may see in one paginated, newest-first
  listing on `board threads --as <id>`, with an optional `--of <member>` filter, and reads any such thread whole with
  its facts on `board thread <thread> --as <id>`, without ever seeing a post its grants do not admit.
- Each thread in `board threads` carries its first non-empty line (`firstLine`), so a viewer needs no `board show` call
  per thread.
- Every `board threads` answer carries an opaque `revision`; passing `--if-changed <revision>` answers immediately that
  nothing changed without listing or reading thread entries (and on NATS without creating any JetStream consumer).
- `board post` takes an optional `--timeout <ms>` and answers within that bound whether the post is delivered, waits
  queued, or is still being tried (`pending: true`), without changing the closed `queued` set or bumping `ANSWER_VERSION`.
- On a local board, read-only and own-record operations (`threads`, `thread`, `members`, `state`, `present`, `heartbeat`,
  `show`, `facts`, `posts`, `inbox`, `records`) start no forwarder, and pure reads create no board folder.
- What a release line keeps across patch, minor, and major releases is stated in `docs/cli-reference.md` and `README.md`.

All behaviour holds alike on the local board and on NATS, and no harness door changes.

**Non-goals.** Leaving a thread, searching messages by text, prefix grants on `read`/`inbox`, and a combined
messages+presence watch stream (all held by later roadmap entries). Explicit user-set thread titles (the first line of
the thread's head post satisfies what a thread is about without adding a command or recurring fact).

**Anti-goals.** Leaking any post (its id, sender, place, or first line) that the reader's `read`/`inbox` grants do not
admit. Bumping `ANSWER_VERSION` from `1` when additive fields and opt-in flags preserve full compatibility. Keeping a
local forwarder alive just because a viewer is open. Growing a NATS credential with `threads` listing permissions per
observed agent.

## 2. Approaches

### Listing threads between agents

1. **Chosen: one unified listing on `board threads --as <reader>` of every thread the reader may see, newest first,
   paginated, with an optional `--of <member>` filter.** A viewer asks once and gets a single deduplicated list of its
   own threads and the agent-to-agent threads it is granted to read.
2. **Rejected: per-member only via `board threads --as <reader> --of <member>`.** Would force a viewer to poll once per
   agent and merge/deduplicate shared threads itself.

### Publishing vs computing cross-agent thread entries

- **NATS:** The forwarder publishes per-reader entries `thread.<reader>.<label>` in `THREADS` for every member whose
  grants admit at least one post in the thread, and reconciles entries when a member's `read`/`inbox` grants change.
  This keeps `board threads` at O(1) NATS consumers and O(1) JWT permission lines even when a reader observes 200 agents.
  The alternative (reading each granted member's own `thread.<member>.>` stream at query time) would require one
  consumer per granted agent (hitting `VIEWS = 4`), bloat the JWT, and leak ungranted messages when a reader has only a
  one-sided `read` or `inbox` grant.
- **Local:** `views/` stays a pure function of `record.sqlite` (never depending on `grants`), preserving the local
  board's publication invariant and ensuring that grants edits take effect immediately even with no forwarder running.
  `local/threads.mjs` reads `grants` live, gathers candidate thread IDs from the granted members' `views/threads/`
  folders, reuses a participant's entry where visibility is proven whole, and computes `threadFor` from `views/thread/`
  where a grant is one-sided or spans multiple candidates.

### Checking whether anything changed

1. **Chosen: `revision` field on `board threads` + `--if-changed <token>` flag on `board threads`.** One command per
   poll: when nothing changed, it returns `{ version: 1, unchanged: true, revision }` immediately; when something
   changed, the same call returns the fresh page with the new `revision`, avoiding a second round-trip and avoiding
   races between a check call and a read call.
2. **Rejected: a separate `board changed` subcommand.** Requires two commands whenever anything changes and adds a new
   subcommand surface for one check.

### Bounding `board post`

1. **Chosen: optional `--timeout <ms>` on `board post`, answering `{ id, pending: true, means }` when the time limit
   arrives after the request is on the board.** Keeps `queued` as the closed set `['no-forwarder', 'unreachable']`
   under `ANSWER_VERSION = 1`, cleanly separates "still being tried within your time bound" from "stuck waiting with no
   forwarder / unreachable board", and preserves unbounded waiting when `--timeout` is omitted.
2. **Rejected: adding `'time-limit'` to `queued`.** Violates the `ANSWER_VERSION = 1` closed-set contract and would
   force `ANSWER_VERSION` to `2` right after `v0.3.0`.

## 3. The parts

Every new rule lives in a pure core; commands and adapters translate and hold none. Because thread entries gain
`firstLine` and NATS `THREADS` gains `thread.=.grants`, `BOARD_FORM` in `src/board-form.mjs` changes to
`'9-owner-reads'`. `ANSWER_VERSION` in `src/answer-version.mjs` stays `1`.

### P-THREADS: threads a reader may see, and `--of <member>`

**Pure core (`src/threads.mjs`, `src/thread-listing.mjs`, `src/thread-answers.mjs`):**

- `threadFor(reader, { id, records, maySee })`: computes a `Thread` over posts admitted by `maySee(post)` (defaulting to
  `isPartyTo(reader, post)` when omitted; adapters pass `(post) => mayShow(grants, reader, post)`).
  - `unread`: count of visible posts to `reader` that are unread (`isUnread`). For a thread `reader` is not a party to,
    no post is to `reader`, so `unread` is `0`. `total.unread` therefore stays strictly "threads holding an unread
    message to `reader`" — never an un-clearable badge for messages `reader` cannot mark read.
  - `finished`: whether `reader` has at least one visible own post (`isPartyTo(reader, post)`) in `id` AND `reader`'s
    latest `finished`/`reopened` fact on `id` is `finished` with no post to or from `reader` since. Requiring a visible
    own post guarantees `finished === false` on both boards whenever `reader` is not currently a party to `id` (even if
    `reader` finished `id` earlier and its own post was later filed away).
  - `participants`: every `from` and `to` of visible posts, sorted by id. `threadsShown` removes `reader` from
    `participants`, so an observed thread between `run/builder` and `run/critic` lists both `[run/builder, run/critic]`
    with their `state`, `since?`, `retiredTo?`, and `project`/`effort`/`role` where `reader` may address them.
  - `first`, `last`, `lastFrom`, `project`, `effort`, `filings`, `kind`, `firstLine`: all computed over visible posts
    alone.
  - **Version check (`ANSWER_VERSION = 1`):** Every existing field of a thread (`id`, `project?`, `effort?`, `first`,
    `last`, `lastFrom`, `unread: number`, `finished: boolean`, `filings: object`, `kind: text`, `participants: list`)
    keeps its exact name, presence, type, and closed-set values.
- `entriesOf(id, held, grants?)` in `src/thread-listing.mjs`: when `grants` is omitted (local board), produces one
  entry per participant as today. When `grants` is given (NATS forwarder), produces one entry for every participant of
  any post in `held` and every member defined in `grants` that `mayShow` at least one post ever in `held`, using
  `maySee = (post) => isPartyTo(member, post) || mayShow(grants, member, post)` (so a grants fault or per-member
  conflict never strips a participant's own entries, while `publishedListFor` still refuses `not-granted` for undefined
  members), plus any previously-published reader passed in `existingReaders` so that a reader who lost visibility gets
  an `emptied` entry.
- `listingAsked` in `src/thread-listing.mjs`: gains optional `of?: MemberId` and `ifChanged?: string`.
- `threadShown(reader, thread, messages, maySee?)` in `src/thread-answers.mjs`: filters `messages` by `maySee(address)`
  (defaulting to `isParty(reader, address)`). Refuses `unknown-thread` when no visible post remains in `thread`.
- `classifyLocalCandidates` (pure core helper in `src/thread-listing.mjs`): given `grants`,
  `reader`, `of?`, and the per-member entry labels from `views.threadEntries(M)` for `M ∈ candidates`:
  - Ignores `emptied` entries when counting candidates.
  - Classifies each candidate thread `id` as **reusable** ONLY when **exactly one** non-emptied candidate `M` has an
    entry for `id` AND `M` has full visibility (`M === reader || (mayRead(reader, M) && mayReadInbox(reader, M))`). Any
    thread with two or more non-emptied candidates or any one-sided candidate is classified as **needs-compute**.
  - For reusable entries where `M !== reader`, adjusts the label to `state: 'open', unread: false` (and the parsed
    thread to `unread: 0, finished: false`).
  - For needs-compute threads, `publishedMessage` (`src/local/view-answers.mjs`) exposes raw covered fact entries
    (`{ kind, record, place }[]`, each with lazy `record()` and `place()` thunks) alongside `facts()` and `log()`. The
    local adapter loads `views.postsEverIn(id)`, reads `msg.post()` and post-level raw facts (`filed`, unread-ending
    facts) only where `isShownTo(grants, reader, msg.address)` (guarding `msg.address !== undefined`, as for
    `threadGiven`, and omitting individual `unreadableMessage` records just as `entriesOf` does rather than failing the
    listing), still reads thread-level raw facts (`placed`, `finished`, `reopened`) from `views.message(id)` even when
    the head post is ungranted, sorts all raw posts and facts by `place` in board record order, and runs
    `threadFor(reader, { id, records, maySee })` so no ungranted post is ever seen and `subjectOf`/`isFinishedFor` match
    NATS. If `ViewNotRead` occurs *after* at least one post in `id` was confirmed visible via `isShownTo`, emits
    `threadStandIn(id)` with a fallback `ThreadLabel` (`place` = max candidate `place` for `id`, `state: 'open'`,
    `unread: false`, `kind: 'conversation'`, `project: '='`, `effort: '='`) for `pageOf`/`totalOf` (and excludes
    `StandIn`s when `--of` is given, matching NATS); if no post was confirmed visible before `ViewNotRead`, omits `id`
    so a one-sided grant never leaks an ungranted thread.
  - When `of` is given, narrows **candidate thread IDs** to those present in `views.threadEntries(of)` *after*
    collecting `entriesByMember` across all granted members `{ reader } ∪ mayRead ∪ mayReadInbox` (never narrowing the
    member set to `[of]`, so multi-candidate threads are not misclassified as single-candidate reusable), and verifies
    `of` is in the visible `participants` (or `of.equals(reader)` for a thread `reader` is in) for **every** candidate
    thread (reusable and computed alike) before including it in the page or in `total`.

**NATS adapter (`src/nats/thread-entries.mjs`, `src/nats/threads.mjs`, `src/nats/permissions.mjs`, `src/nats/subjects.mjs`, `src/nats/pass-plan.mjs`):**

- `SUBJECTS.threadsGrants`: `thread.=.grants` (forwarder-only; no member `DIRECT.GET`), storing the last-published
  snapshot `{ members, retired }` of each member's sorted `read`/`inbox` sets and the board's `retired` (member→successor)
  map.
- `SUBJECTS.threadsMetaRev`: `thread.=.meta-rev` (content-free marker with empty payload), written by `threadsPublished`
  *before* updating `SUBJECTS.threadsGrants` whenever `members` (`read`/`inbox`) or `retired` changes, so members can
  detect grants or retirement changes without reading any other member's grants and with full crash safety.
- `SUBJECTS.toMemberInThread(thread, member)` and `SUBJECTS.fromMemberInThread(thread, member)`: individual directional
  thread-index filters.
- `threadsPublished(client, { grants, sayFault, progressed })`:
  - When `!areReadWhole(grants)`, returns immediately without advancing `SUBJECTS.threadsFollowed` or reconciling
    `SUBJECTS.threadsGrants`, so a transient grants fault neither strips observer entries nor leaves observer threads
    permanently missing or stale once the grants table recovers.
  - Computes `entriesOf(thread, records, grants, { existingReaders })` where `existingReaders` comes from `held` entries
    on `SUBJECTS.entriesOfThread(thread)` (filtering `entry.subject !== undefined` in both `existingReaders` extraction
    and `entriesToWrite`, and parsing each reader through `readOr(entry.subject, () => MemberId.parse(SUBJECTS.memberIn(entry.subject)), sayFault)`
    so `entriesOf` receives `MemberId` instances and a corrupt subject never crashes `threadPublished`).
  - Guards `threadPublished`'s staleness retry with `recordedAt > 0 && isWhole && records.every(({ place }) => place < recordedAt)`
    so reconciliation calls with `recordedAt = 0` on empty `records` do not retry 8 times and fail.
  - Breaks out of the facts loop (`if (facts.length === 0) break;`) so grants/retirement reconciliation still runs on
    passes with no new facts.
  - Grants & retirement reconciliation: compares the current `{ members, retired }` snapshot against
    `SUBJECTS.threadsGrants` (treating an absent or unreadable `SUBJECTS.threadsGrants` as `{ members: {}, retired: {} }`
    so the first pass initializes it and a lost/damaged record self-heals). For each member `target` added to or removed
    from any reader's `read` set, pages `SUBJECTS.fromMemberInThread('*', target)` with `client.page`, and for each
    `target` added to or removed from any reader's `inbox` set, pages `SUBJECTS.toMemberInThread('*', target)` with
    `client.page` (each a single subject string, since `forwarderPermissions` uses `client.page` rather than
    `client.list`), republishing each found thread via `publishedPastFaults(client, thread, 0, { grants, sayFault,
    progressed, threw })` (isolating non-board per-thread faults while still returning `false` on concurrent-modification
    exhaustion). If `publishedPastFaults` returns `false` on any thread, returns early without updating
    `SUBJECTS.threadsMetaRev` or `SUBJECTS.threadsGrants` so the next pass retries it. Otherwise, if either `members` or
    `retired` changed, reads `metaSeq = (await client.get(THREADS, SUBJECTS.threadsMetaRev))?.seq ?? 0`, writes
    `SUBJECTS.threadsMetaRev` with `client.writeAfter(SUBJECTS.threadsMetaRev, '', { of: SUBJECTS.threadsMetaRev, after:
    metaSeq })` (returning early if `undefined`), and then updates `SUBJECTS.threadsGrants` with `writeAfter` (so a crash
    between the two causes at most one extra full read rather than a permanently stalled `--if-changed`).
- `permissionsFor(grants, member)` and pure helpers in `src/nats/permissions.mjs`:
  - Replaces `...SUBJECTS.ofMemberInThread('*', member)` with `STREAM` listing filters
    `board.thread.*.*.${digest(whose)}.*` for each `whose` in `inboxes` and `board.thread.*.*.*.${digest(from)}` for
    each `from` in `sources` (since `inboxes` and `sources` already include `member`, avoiding duplicate lines while
    enabling `board thread <id>` on observed threads).
  - Adds `${API}.DIRECT.GET.${THREADS}.${SUBJECTS.threadsFollowed}` and
    `${API}.DIRECT.GET.${THREADS}.${SUBJECTS.threadsMetaRev}` (two static lines, O(1) credential impact; no member
    access to `thread.=.grants`).
  - `mayShowUnder(permissions, address)`: pure predicate checking `postFilters(permissions)` for `postsTo(to)` or
    `postsFrom(from)`.
  - `threadIndexFilters(permissions, thread, participants?)`: pure selector returning deduplicated directional
    `toMemberInThread` / `fromMemberInThread` filters permitted by `permissions` (narrowed to `participants` when given,
    or all permitted filters on fallback).
- `nats/threads.mjs`:
  - `threads(client, given, lookUps)`: validates `publishedListFor(client)` (refusing `not-granted` tombstones) before
    comparing `ifChanged`. Lists `thread.<reader>.<label>` as today. When `of` is given, drives a pure walk
    (`src/walk.mjs`) in `src/thread-listing.mjs` that batches entry reads in descending `place` order, skips both
    `undefined` (emptied after `labelsListed`) and `StandIn` entries (no `participants`), and filters to entries where
    `participants` includes `of` (or `client.member` when `of.equals(client.member)`): when `!asked.counted &&
    asked.limit === 0`, returns `{ given: [], next: undefined }` with no scan; when `asked.counted`, scans all matching
    open entries for exact `total` (even when `limit === 0`, emitting `given: []` and `next: undefined`), passing the
    `--of`-matched labels into `listingGiven` instead of the unfiltered `labels`; when `!asked.counted && asked.limit >
    0`, scans until `limit + 1` matching entries are found (or labels are exhausted) and emits `next` only when a
    `(limit + 1)`-th match exists. Without `of`, `total` remains label-only.
  - `thread(client, id)`: first fetches `entryOf(client, id)` (1 direct get on `THREADS`). Uses
    `threadIndexFilters(client.permissions, id, participants)` where `participants` is
    `[...entry.participants, client.member]` when `entry` is present and not a `StandIn` (`!isStandIn(entry)` — always
    including `client.member` so own just-posted replies are visible immediately even if `THREADS` lags; newly-joined
    third-party participants in an existing thread may take one forwarder pass as in `board threads`), and `undefined`
    (full permitted fallback) when `entry` is absent or a `StandIn`. Runs `client.list` with bounded concurrency
    `<= VIEWS - 1` so fallback never collides on `VIEWS = 4`, and passes
    `(address) => mayShowUnder(client.permissions, address)` to `threadShown`.

**CLI (`src/subcommands.mjs`):**

- `board threads`: adds `[--of <id>]` and `[--if-changed <text>]`.
- `board thread`: contract updated to state it shows every post in `<thread>` that `<id>` may see (`mayShow`).

### P-ABOUT: what each thread is about

**Pure core (`src/threads.mjs`, `src/thread-listing.mjs`):**

- `firstLineOf(text)` (pure function): splits `text` on `/\r\n|\r|\n|\u2028|\u2029/`, replaces remaining control
  characters (`/\p{Cc}/gu`) with a space, trims each line, finds the first non-empty line, and truncates to at most
  `MAX_SHORT_LINE_LENGTH` (256) UTF-16 code units without splitting a surrogate pair. Returns `undefined` when `text`
  has no non-empty line.
- `threadFor` sets `firstLine: firstLineOf(first.text)` (omitted when `undefined`).
- `THREAD` shape in `src/thread-listing.mjs` gains `firstLine: 'line?'`.

### P-CHANGED: whether anything changed

**Pure core (`src/thread-listing.mjs`, `src/thread-answers.mjs`):**

- `threadRevision(parts)` (pure function): deterministic SHA-256 digest (hex, 32 chars) over the canonical JSON of the
  board's change inputs for `reader`:
  - **Local:** `{ board: mark.board ?? '', commit: mark.commit, token: mark.token ?? '', grants: readerGrantsDigest(grants, reader) }` where `readerGrantsDigest` hashes `reader`'s `read`, `inbox`, `addressable` member descriptions (`id`, `project`, `effort`, `role`), and `grants.retired` (all retired→successor pairs, which are already public via `successorOf`).
  - **NATS:** `{ followed: threadsFollowedText, followedSeq, metaSeq, addressableSeq }` from 3 direct gets
    (`SUBJECTS.threadsFollowed`, `SUBJECTS.threadsMetaRev`, and `$KV.addressable.<reader>` after `publishedListFor`
    confirms the entry is not a `not-granted` tombstone).
- `board threads --as <id> [--if-changed <text>]`:
  - Every full answer carries `revision: "<token>"`.
  - When `ifChanged !== undefined && ifChanged === currentRevision`, returns `{ unchanged: true, revision: currentRevision }`
    immediately (passing through `answerOfListing` without calling `statesSaid` or adding `means`) without listing
    thread entries, reading thread files, or creating NATS consumers.
  - When `ifChanged !== currentRevision` (including an unknown, malformed, or other-board token), proceeds and returns
    the full page with the current `revision`.
  - Scope of `revision`: covers messages, facts, thread filings/placings/finishes/reopens, and grants affecting the
    reader. Does not include member presence renewals so idle receiver heartbeats do not cause false invalidations.
    Refuses `not-granted` for an undefined reader before comparing `ifChanged`.

### P-RELEASE: what a release keeps

**Documents (`docs/cli-reference.md`, `README.md`) and contract test (`test/answer-version.test.mjs`):**

- `docs/cli-reference.md` adds a **Release lines** subsection right under the `version` contract stating:
  - **Patch releases (`0.N.x`):** keep `version`, `BOARD_FORM`, and CLI forms/exit codes; only fixes and additive
    changes land, and no board rebuild is needed.
  - **Minor releases while `0.x` (`0.3.x` → `0.4.0`):** may change `BOARD_FORM` (requiring a fresh board as `Upgrading`
    describes) and add fields, options, subcommands, or refusal codes while keeping `version` unchanged; may raise
    `version` only when a breaking answer-form change is made, noted in `EFFORTS.md` and release notes.
  - **From `1.0.0` onward:** within one major line (`1.x.y`), `version` never rises and all changes to `board`'s answers
    and CLI are strictly additive; only a new major release (`2.0.0`) may raise `version`.
  - **Machine check:** a program checks `answer.version === <expected>`, never the package version string.
- `README.md` replaces its early-version note with a concise pointer to the release-line and upgrading rules in
  `docs/cli-reference.md`.
- `test/answer-version.test.mjs` adds form guards for `firstLine?`, `revision`, `threads, unchanged`
  (`revision:text unchanged:boolean`), and `post, pending` (`id:text means:text pending:boolean`), while asserting
  `ANSWER_VERSION === 1` and all five closed sets unchanged.

### P-POST-BOUND: a bound on `post`

**Pure core (`src/forwarder/submission.mjs`, `src/records.mjs`):**

- `MEANING_OF_PENDING` in `src/records.mjs`: explains that the post's request is on the board and still being tried by
  the forwarder within the caller's `--timeout`, that it need not be posted again (and posting again without `--id`
  makes a second message), and that `board facts <id> --as <from>` shows `delivered` once it is.
- `answerOfPost(id, settled)` in `src/forwarder/submission.mjs`:
  - `settled.held !== undefined` → `{ id, thread: settled.held.thread }`
  - `settled.queued === TIME_LIMIT` → `{ id, pending: true, means: MEANING_OF_PENDING }`
  - `settled.queued === NO_FORWARDER | UNREACHABLE` → `{ id, queued, why?, means: meaningOfQueued('post', queued) }`
- `board post` in `src/subcommands.mjs`: adds optional `[--timeout <ms>]` and calls `io.port({ timeout })`.
  - When `--timeout` is omitted, `deadline` is `Infinity` and behaviour is unchanged.
  - When `--timeout <ms>` is given, `timing.deadline = clock.now() + timeout` bounds the entire post:
    - **Local:** `byTheDeadline(starter, timing)` bounds forwarder startup; `writtenAndDecided` / `decided` bound the
      wait. Even `--timeout 0` writes the request, kicks off a forwarder if needed, and returns `{ id, pending: true,
      means }` (or `{ id, thread }` if already delivered).
    - **NATS:** `reconnecting.mjs` takes an explicit `boundReconnects: !recordsItsEnd` option from `openNatsBoard`;
      when `boundReconnects` is true and `timing.deadline < Infinity`, it bounds reconnect `open()` by `timing.deadline`
      and treats `isOver(untilReached.deadline)` as `isGivenUp` in `close()` even when `wasReached` is `true` (so a
      dropped socket followed by a hanging reconnect cannot overrun `--timeout` during shutdown, while
      `board-receive --timeout` with `recordsItsEnd === true` is unaffected). For a server that accepts `connect()` and
      then hangs mid-post
      (`door.posted()`, `door.write()`, `door.held()`, `door.hasForwarder()`), `asking-again.mjs` supports an absolute
      `deadline` (failing fast with `NeverAnswered` when `clock.now() >= deadline` before issuing another request), and
      `board-client.mjs` and `request-slots.mjs` compute per-request `timeout = Math.max(1, Math.min(requestWait,
      deadline - clock.now()))` dynamically per call across `reasking`, `writeOnce`, and `lastMessages` (`requestStored`)
      ONLY when `timing.deadline < Infinity && !recordsItsEnd`, leaving `patienceOf` (for `finishingStop` /
      `board-receive`) and `askingOnce`/`stateConsumer`/`pullOne` (for `take` / `listen --timeout 0` reachability and
      `LEAST_PULL_MS`) untouched. (`board-read --timeout`, which has `!recordsItsEnd`, also benefits from this clamp and
      still yields `kept` on a hanging server.) If the deadline arrives before connecting, `post` refuses `no-board`
      (nothing written); if during an unconfirmed write, refuses `unconfirmed` with `id`; if after the write landed,
      returns `{ id, pending: true, means }`.

### P-QUIET-READ: a read that starts nothing

**Local adapter (`src/local/board-waits.mjs`, `src/local/adapter.mjs`, `src/local/folder-opening.mjs`):**

- `openLocalBoard` divides port operations into three explicit tiers in `afterOpening`, tracking three independent
  cached stage promises (`checked`, `formed`, `started`, each cleared on failure) so a port that runs a read first and
  later runs `heartbeat` or `post` still runs the higher stage:
  - **Needs a forwarder (`NEEDS_FORWARDER`):** `post`, `markRead`, `recordInTheLog`, `take`, `nextUnread`. Runs
    `formed` (`boardFolderInThisForm`) and `started` (`starter.ensure()`).
  - **Own-record writes (`OWN_WRITE`):** `heartbeat`, `recordBaseline`, `recordLayer`, `startRun`, `commitWake`,
    `releaseHandOver`, `changeTurn`. Runs `formed` (`boardFolderInThisForm`) only (never `started`).
  - **Pure reads (`READ_ONLY`):** `threads`, `thread`, `members`, `memberState`, `successorOf`, `present`,
    `ownPresence`, `facts`, `posts`, `inbox`, `show`, `records`, `mayPost`, `armedReceiver`, `unreadCount`, `lastWake`,
    `turn`, `conversationsUnder`. Runs `checked` (`boardFolderFormChecked`: refuses `bad-record` for wrong form or
    unformed data, refuses `no-board` for another user's unmade folder, and leaves an absent or unmade own folder
    untouched without creating directories or writing `form`) and never `started`.
- `launched()` awaits `starter.launched()` only if `started` was ever invoked.
- Result: an open viewer calling `board threads`, `board thread`, `board members`, `board state`, `board present`,
  `board heartbeat`, `board show`, `board facts`, `board posts`, or `board inbox` starts no local forwarder, and pure
  reads on an uninitialized folder leave nothing on disk.

## 4. Reach beyond the diff

Every existing flow that meets the interfaces changed by this effort:

1. **`board ask <ask> --as <id>` (`src/subcommands.mjs`):** Currently calls `port.thread(as, ask)` to verify `<id>` may
   file its turn's reply into `<ask>`. Because `port.thread` now returns threads `<id>` can only observe via
   `read`/`inbox`, `board ask` MUST also verify that `<id>` is a party (`from` or `to`) to at least one visible post in
   `<ask>`, refusing `unknown-thread` otherwise. Otherwise `board-turn` would fail `refuseUnlessMayJoin` at turn end.
2. **`board file`, `board place`, `board finish`, `board reopen` (`src/forwarder/thread-decisions.mjs`):** Forwarder
   decisions already check `mayMove` / `refuseUnlessMayJoin` / `checkIsInThread` (`hadPostIn`), so an observer with
   `read`/`inbox` cannot mutate a thread it is not a party to. Covered by unit and port tests.
3. **`latestFrom` and `answerAboutPost` in `src/turn-door.mjs`:** `latestFrom` calls `port.thread(member, thread)` and
   finds the last post matching `from.equals(owner)`. Previously `port.thread` returned only posts where `member` was a
   party, so `from.equals(owner)` implied `to.equals(member)`. With cross-agent `port.thread`, if `member` has
   `read: [owner]` or `inbox: [other]`, it could match a post from `owner` to `other`. Guard `latestFrom` with
   `from.equals(owner) && to.equals(member)`. Also guard `answerAboutPost` (`queued === undefined && pending ===
   undefined`) defensively so a timed-out `pending` post is never misclassified as `taken`.
4. **NATS request and reconnect deadline (`src/nats/board-client.mjs`, `src/nats/request-slots.mjs`, `src/nats/reconnecting.mjs`):**
   Bounding per-request timeouts, `reasking`, `writeOnce`, `lastMessages` (`requestStored`), and reconnect `open()` by
   `timing.deadline` ONLY when `timing.deadline < Infinity && !recordsItsEnd` keeps `take`'s
   `askingOnce`/`stateConsumer`/`pullOne` (`listen --timeout 0`, 5 s reachability, `LEAST_PULL_MS`) and `finishingStop`
   (`board-receive`) untouched, while `board-read --timeout` (`!recordsItsEnd`) uses the clamp and still yields `kept`
   when a server hangs mid-read. Verify against `nats-doors.integration.mjs` and `nats-adapter.integration.mjs`.
5. **Local `afterOpening` and `post` deadline integration tests:**
   - `test/local-started-forwarder-deadline.integration.mjs` asserts `queued === 'time-limit'` on a timed-out `post`;
     update to assert `pending === true`.
   - `test/local-started-forwarder.integration.mjs` has six cases relying on `memberState` or `present` starting a
     forwarder or creating the board folder; update them to use `NEEDS_FORWARDER` operations (`post` / `take`) and add
     assertions that `memberState`, `present`, `threads`, `thread`, `members`, and `heartbeat` start none.
   - `test/local-damaged-record.integration.mjs` (`forwarderStartedAndFailed`) calls `present(critic)` to start a
     forwarder and observe its failed lease; update it to use a `NEEDS_FORWARDER` operation so the `UNSERVABLE_RECORDS`
     cases still start the forwarder.
6. **NATS credential size (`test/nats-connection.integration.mjs`):** Adding thread-index filters for `read` and `inbox`
   adds 8 lines (~900 bytes) per member granted both `read` and `inbox` (`2 filters × VIEWS=4`), ~180 KiB for 200 agents.
   Verify 200+ granted members still fit well within the 1 MiB credential limit (`MAX_CONTROL_LINE`).
7. **`BOARD_FORM` (`src/board-form.mjs`):** Changing to `'9-owner-reads'` updates `docs/cli-reference.md` and the three
   form tests: `test/stored-records-form.test.mjs`, `test/nats-record-form.test.mjs`, and
   `test/local-board-form.integration.mjs`.

## 5. Acceptance criteria

- **A70 (`P-THREADS`):** A reader with `read` and/or `inbox` grants lists all threads it may see (its own and between
  other agents) in one paginated, newest-first `board threads --as <reader>` listing, deduplicated; `--of <member>`
  narrows to threads involving `<member>`; `board thread <id> --as <reader>` returns all visible posts with their facts
  and refuses `unknown-thread` when none is visible.
- **A71 (`P-THREADS`):** A reader with a one-sided grant (`read` without `inbox`, or `inbox` without `read`) sees only
  the posts its grant admits in both `board threads` (`first`, `last`, `lastFrom`, `firstLine`, `participants`, `place`)
  and `board thread`, never leaking an ungranted post.
- **A72 (`P-THREADS`):** For a thread the reader is not a party to, `unread` is `0`, `finished` is `false`, `total.unread`
  counts only threads with unread messages to the reader, and `participants` lists the visible participants. `board ask`,
  `board finish`, `board reopen`, `board place`, and `board file` refuse an observer that is not a party, and
  `latestFrom` in `src/turn-door.mjs` matches only posts where `to.equals(member)`.
- **A73 (`P-THREADS`):** On both local and NATS boards, granting or revoking `read`/`inbox` in the grants tables updates
  which threads `board threads` and `board thread` return (on NATS after a forwarder pass and with a matching credential
  for `board thread`), without stripping entries during a grants table fault (`!areReadWhole`).
- **A74 (`P-ABOUT`):** Each thread in `board threads` carries `firstLine` — the first non-empty line of its visible head
  post, control characters normalized, trimmed, capped at 256 code units without splitting surrogate pairs, and omitted
  when the head post has no non-empty line.
- **A75 (`P-CHANGED`):** `board threads` returns an opaque `revision`. Calling `board threads --if-changed <revision>`
  when nothing changed returns `{ version: 1, unchanged: true, revision }` without reading thread entries or creating
  NATS consumers; after a new post, fact, thread change, or grants change, it returns the full updated page with a new
  `revision`. An unknown or other-board `--if-changed` token returns the full page.
- **A76 (`P-POST-BOUND`):** `board post --timeout <ms>` answers within its bound: `{ id, thread }` when delivered,
  `{ id, queued, why?, means }` when no forwarder or unreachable, `{ id, pending: true, means }` when the request is on
  the board and still being tried at the deadline, and `no-board` / `unconfirmed` when the board cannot be reached. On
  NATS, a server that accepts TCP and never answers still ends by the timeout. Without `--timeout`, `post` keeps its
  unbounded wait while a forwarder runs.
- **A77 (`P-QUIET-READ`):** On a local board, `board threads`, `board thread`, `board members`, `board state`,
  `board present`, `board show`, `board facts`, `board posts`, `board inbox`, `board heartbeat`, and `board-recorder`
  start no forwarder; pure reads on an absent or unmade own folder create no folder or `form` file while still refusing
  a folder of another form or unformed data.
- **A78 (`P-RELEASE`):** `docs/cli-reference.md` and `README.md` state what patch (`0.N.x`), minor (`0.x`), and major
  (`1.x.y`) releases keep; `ANSWER_VERSION` stays `1`, all closed sets stay unchanged, and `test/answer-version.test.mjs`
  guards all new and existing forms.
