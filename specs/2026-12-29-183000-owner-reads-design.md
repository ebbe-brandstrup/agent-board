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
  - `finished`: whether `reader`'s latest `finished`/`reopened` fact on `id` is `finished` with no post to or from
    `reader` since. Because `checkIsInThread` refuses `finish` by non-parties, `finished` is `false` for observed
    threads.
  - `participants`: every `from` and `to` of visible posts, sorted by id. `threadsShown` removes `reader` from
    `participants`, so an observed thread between `run/builder` and `run/critic` lists both `[run/builder, run/critic]`
    with their `state`, `since?`, `retiredTo?`, and `project`/`effort`/`role` where `reader` may address them.
  - `first`, `last`, `lastFrom`, `project`, `effort`, `filings`, `kind`, `firstLine`: all computed over visible posts
    alone.
  - **Version check (`ANSWER_VERSION = 1`):** Every existing field of a thread (`id`, `project?`, `effort?`, `first`,
    `last`, `lastFrom`, `unread: number`, `finished: boolean`, `filings: object`, `kind: text`, `participants: list`)
    keeps its exact name, presence, type, and closed-set values.
- `entriesOf(id, held, grants?)` in `src/thread-listing.mjs`: when `grants` is omitted (local board), produces one
  entry per participant as today. When `grants` is given (NATS forwarder), produces one entry for every member defined
  in `grants` that `mayShow` at least one post ever in `held`, plus any previously-published reader passed in
  `existingReaders` so that a reader who lost visibility gets an `emptied` entry.
- `listingAsked` in `src/thread-listing.mjs`: gains optional `of?: MemberId` and `ifChanged?: string`.
- `threadShown(reader, thread, messages, maySee?)` in `src/thread-answers.mjs`: filters `messages` by `maySee(address)`
  (defaulting to `isParty(reader, address)`). Refuses `unknown-thread` when no visible post remains in `thread`.
- `localVisibleThreads` (pure core helper in `src/thread-listing.mjs` or `src/local/thread-views.mjs`): given `grants`,
  `reader`, `of?`, and the per-member entry labels from `views.threadEntries(M)` for `M ∈ candidates`:
  - Classifies each candidate thread `id` as either **reusable** (a single candidate `M` with full visibility
    `M === reader || (mayRead(reader, M) && mayReadInbox(reader, M))` and no conflicting candidate, or two full-visibility
    candidates with identical `place` and `reader` not a third) or **needs-compute** (any one-sided grant or multi-view
    thread).
  - For reusable entries where `M !== reader`, adjusts the label to `state: 'open', unread: false` (and the parsed
    thread to `unread: 0, finished: false`).
  - For needs-compute threads, the local adapter loads `views.postsEverIn(id)` and runs `threadFor(reader, { id,
    records, maySee })` so no ungranted post is ever seen.
  - When `of` is given, narrows candidates to threads present in `views.threadEntries(of)` and verifies `of` is in
    `participants` of any computed thread.

**NATS adapter (`src/nats/thread-entries.mjs`, `src/nats/threads.mjs`, `src/nats/permissions.mjs`, `src/nats/subjects.mjs`):**

- `SUBJECTS.threadsGrants`: `thread.=.grants`, storing the last-published map of each member's sorted `read` and `inbox`
  sets.
- `threadsPublished(client, { grants, sayFault, progressed })`:
  - Computes `entriesOf(thread, records, grants, { existingReaders })` where `existingReaders` comes from `held` entries
    on `SUBJECTS.entriesOfThread(thread)` so revoked readers receive an `emptied` entry.
  - Grants reconciliation: when `areReadWhole(grants)`, compares the current `read`/`inbox` map against
    `SUBJECTS.threadsGrants`. For each member `target` added to or removed from any reader's `read` or `inbox` set, lists
    every thread of `target` via `SUBJECTS.ofMemberInThread('*', target)` and republishes each via `threadPublished`,
    then updates `SUBJECTS.threadsGrants` with `writeAfter`. A forwarder crash mid-reconciliation leaves
    `SUBJECTS.threadsGrants` unchanged so the next forwarder completes it idempotently. While `!areReadWhole(grants)`,
    skips reconciliation so a transient grants fault never strips entries.
- `permissionsFor(grants, member)`:
  - Adds `STREAM` listing filters `board.thread.*.*.${digest(whose)}.*` for each `whose` in `inboxes` and
    `board.thread.*.*.*.${digest(from)}` for each `from` in `sources` (enabling `board thread <id>` on observed
    threads).
  - Adds `${API}.DIRECT.GET.${THREADS}.${SUBJECTS.threadsFollowed}` and
    `${API}.DIRECT.GET.${THREADS}.${SUBJECTS.threadsGrants}` (two static lines, O(1) credential impact).
- `nats/threads.mjs`:
  - `threads(client, given, lookUps)`: lists `thread.<reader>.<label>` as today. When `of` is given, reads entries in
    descending `place` order (batched by `READ_AT_ONCE`) and filters to those where `participants` includes `of` (or
    `client.member` when `of.equals(client.member)`). Without `of`, `total` remains label-only.
  - `thread(client, id)`: first fetches `entryOf(client, id)` (1 direct get on `THREADS`). Queries `ofMemberInThread`
    for `client.member` plus any participant in `entry` covered by the credential's granted `sources`/`inboxes` filters.
    If `entry` is absent (e.g., before `THREADS` publishes a brand-new post), falls back to querying all permitted
    thread-index filters so a just-posted thread is readable immediately.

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
  - **Local:** `{ board: mark.board ?? '', commit: mark.commit, token: mark.token ?? '', grants: readerGrantsDigest(grants, reader) }` where `readerGrantsDigest` hashes `reader`'s `read`, `inbox`, and `addressable` member descriptions (`id`, `project`, `effort`, `role`, `retiredTo`).
  - **NATS:** `{ followed: threadsFollowedText, followedSeq, grantsSeq, addressableSeq }` from 3 direct gets
    (`SUBJECTS.threadsFollowed`, `SUBJECTS.threadsGrants`, `$KV.addressable.<reader>`).
- `board threads --as <id> [--if-changed <text>]`:
  - Every full answer carries `revision: "<token>"`.
  - When `ifChanged !== undefined && ifChanged === currentRevision`, returns `{ unchanged: true, revision: currentRevision }`
    immediately without listing thread entries, reading thread files, or creating NATS consumers.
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
    - **NATS:** `openNatsBoard` bounds `patienceOf` by `timing.deadline` whenever `timing.deadline < Infinity` (not only
      when `finishingStop` is set), so a server that accepts TCP and hangs does not overrun `--timeout`. If the deadline
      arrives before connecting, `post` refuses `no-board` (nothing written); if during an unconfirmed write, refuses
      `unconfirmed` with `id`; if after the write landed, returns `{ id, pending: true, means }`.

### P-QUIET-READ: a read that starts nothing

**Local adapter (`src/local/board-waits.mjs`, `src/local/adapter.mjs`, `src/local/folder-opening.mjs`):**

- `openLocalBoard` divides port operations into two explicit sets:
  - **Needs a forwarder (`NEEDS_FORWARDER`):** `post`, `markRead`, `recordInTheLog`, `take`, `nextUnread`. Opening calls
    `boardFolderInThisForm(root, now)` and `starter.ensure()`.
  - **Starts nothing (`READ_ONLY` and `OWN_WRITE`):**
    - `READ_ONLY`: `threads`, `thread`, `members`, `memberState`, `successorOf`, `present`, `ownPresence`, `facts`,
      `posts`, `inbox`, `show`, `records`, `mayPost`, `armedReceiver`, `unreadCount`, `lastWake`, `turn`,
      `conversationsUnder`. Validates the folder form in read-only mode (`boardFolderFormChecked`: refuses `bad-record`
      for wrong form or unformed data, refuses `no-board` for another user's unmade folder, and leaves an absent or
      unmade own folder untouched without creating directories or writing `form`), and NEVER calls `starter.ensure()`.
    - `OWN_WRITE`: `heartbeat`, `recordBaseline`, `recordLayer`, `startRun`, `commitWake`, `releaseHandOver`,
      `changeTurn`. Calls `boardFolderInThisForm(root, now)` (since it writes to the member's own folder) and NEVER
      calls `starter.ensure()`.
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
3. **`board-turn` (`src/turns/`):** Calls `port.threads(member, { open: true, limit })` to show recent asks to an agent
   at prompt time. Check whether an agent with `read`/`inbox` grants (e.g. a coordinator) should see other agents'
   threads in its own `board-turn` prompt list! **Catch:** `board-turn` should pass `of: member` to `port.threads` so
   an agent's prompt only lists *its own* open asks (threads it is a party to and can pass to `board ask`)!
4. **NATS `patienceOf` (`src/nats/adapter.mjs`):** Bounding `patienceOf` by `timing.deadline` when `deadline < Infinity`
   also touches `board listen --timeout <ms>`. Verify `listen --timeout` still honours its documented minimum 5 s server
   reachability (`reachedForOneLook`) and does not regress any `nats-doors.integration.mjs` or `nats-adapter.integration.mjs`
   case.
5. **Local `afterOpening` (`test/local-started-forwarder.integration.mjs`):** One existing test asserts that
   `memberState` starts a forwarder. Update it to assert that `post` / `take` starts a forwarder while `memberState`,
   `threads`, `thread`, `members`, and `heartbeat` start none.
6. **NATS credential size (`test/nats-connection.integration.mjs`):** Adding thread-index filters for `read`/`inbox`
   members adds ~4 lines per granted member (~380 bytes). Verify 200+ granted members still fit well within the 1 MiB
   credential limit (`MAX_CONTROL_LINE`).
7. **`BOARD_FORM` (`src/board-form.mjs`):** Changing to `'9-owner-reads'` updates every stored-form test and
   `docs/cli-reference.md` / `test/board-form.test.mjs`.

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
  `board-turn` lists only the agent's own threads (`of: member`).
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
