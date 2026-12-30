# Each agy conversation knows whether its own receiver attached: design

**Journal:** [`journal.md`](../efforts/2026-12-30-agy-receiver-attach/journal.md)

## 1. What this is for

With several conversations open in one `agy` process, one conversation can be left without a receiver until its user types, as [`ROADMAP.md`](../ROADMAP.md#each-agy-conversation-knows-whether-its-own-receiver-attached), [`TECH_DEBT.md`](../TECH_DEBT.md#an-agy-conversation-can-be-left-without-a-receiver-where-another-conversations-took-its-place-unseen), and [`KNOWN_LIMITATIONS.md`](../KNOWN_LIMITATIONS.md#with-several-agy-conversations-open-one-can-stop-hearing-the-board-until-you-type) record.

**Why it happens.** A member's record on the board holds one receiver: the last to attach across all conversations of that member. Today, `agy`'s hooks read that shared record to learn whether their own conversation's receiver attached. If conversation A's model call fails, A asks its agent for a receiver, that receiver attaches, and conversation B's receiver takes the member's record before any hook of A runs, conversation A never learns that its own receiver attached. If A's receiver then ends handing nothing over (leaving A's prompt count unchanged), A's hooks treat the last request as still unanswered and ask for no replacement until the user types.

**Goal.** Remove the cause: each `agy` conversation's receiver attaching is kept where only that conversation writes, so another conversation taking the member's record can never hide that this conversation's receiver attached. Remove the closed entries from `ROADMAP.md`, `TECH_DEBT.md`, and `KNOWN_LIMITATIONS.md`.

**Non-goals.** Changing `BOARD_FORM` or board storage formats; changing how other harnesses (`claude`, `pi`, `codex`) arm or track receivers; changing `agy`'s multi-conversation takeover order (`placeOf`) or `keptReads` sandbox allowances.

**Anti-goals.** Asking an agent for a receiver in an endless loop when receiver startup genuinely fails (`no-board`, `harness-process-unknown`, `not-granted`); adding extra board round-trips to `board-agy-hook` (which would regress the one-operation-per-hook slow-board guarantee); introducing harness-name branches into shared receiver cores.

## 2. Approaches

Three places were weighed for keeping a conversation's last attached receiver:

1. **Chosen: A per-conversation file in agy's conversation folder (`<ANTIGRAVITY_APP_DATA_DIR>/brain/<conversationId>/scratch/agent-board-attached-receiver.json`).**
   - Written atomically by `board-receive` once the receiver has attached (confirmed armed on the member's record, or standing by for another conversation of the same process).
   - Read by `board-agy-hook` from `${event.artifactDirectoryPath}/scratch/agent-board-attached-receiver.json` right beside the three other per-conversation files the hooks already keep there (`agent-board-kept-by-hooks.json`, `agent-board-turn-starts.json`, `agent-board-read-through.json`).
   - **Trade-offs:** Relies on `ANTIGRAVITY_APP_DATA_DIR/brain/<conversationId>` matching `event.artifactDirectoryPath` (already relied on by `agySays` and `agyIdleness`, tracked in `TECH_DEBT.md`). Zero board round-trips, zero NATS load, zero `BOARD_FORM` bump, zero changes to `MemberRecord` or other harnesses, works inside the real-harness macOS sandbox, and is cleaned up automatically by agy when a conversation is deleted or `/btw` is dismissed.

2. **Rejected: A per-conversation map inside `MemberRecord` on the board.**
   - Avoids relying on agy's data folder layout, but bumps `BOARD_FORM` for every local and NATS board, adds agy-only multi-conversation state and eviction caps to the shared member record of all four harnesses, and remains shared state written by all conversations rather than per-conversation storage.

3. **Rejected: A per-conversation file in `config.stateFolder`.**
   - Avoids relying on agy's data folder layout and avoids bumping `BOARD_FORM`, but `config.stateFolder` is outside the real-harness macOS sandbox (`EPERM` in `test/flows/*.flow.mjs`), requires stale-file garbage collection, and splits agy's per-conversation state across two locations.

## 3. Design

### 3.1 The primitive: per-conversation attached-receiver record

A small pure module (`src/agy/attached-receiver.mjs`) owns the file path and wire format:

- **Path:** `attachedReceiverFile(artifactDirectoryPath)` returns `${artifactDirectoryPath}/scratch/agent-board-attached-receiver.json`; `attachedReceiverIn(dataFolder, session)` resolves `path.join(dataFolder, 'brain', session)` through `attachedReceiverFile`.
- **Format:** `serialiseAttachedReceiver(receiver)` writes `{"receiver":"<BoardId>"}` (validating `receiver` as a `BoardId`).
- **Reading:** `parseAttachedReceiver(text)` parses the JSON and validates `receiver` as a `BoardId`, returning the receiver id string, or `undefined` on malformed JSON or invalid shape so hooks fail open rather than breaking on a damaged file.

### 3.2 When a receiver records its attaching (shared walk, data-driven door)

The receiver walk (`src/receiver/receiver-walk.mjs`) gains one ask, `ASKS.attached` (`{ ask: ASKS.attached, receiver }`), emitted **at most once** per receiver walk, at the moment the receiver is confirmed alive and attached for its conversation:

1. **Serving on the member's record (`served`):** Right after the first `whyItMustEnd(receiver)` check passes — which confirms via `ASKS.armed` that this receiver's `waiter-armed` event was actually admitted and is the member's armed receiver, and runs before any `ASKS.next`, `ASKS.commit`, or hand-over.
2. **Standing by for another conversation of the same process (`servedInItsPlace`):** When `place === 'stands-by'` **and** the board was actually reached and named another serving conversation (`serving.session !== undefined`), right before the standby wait. A receiver that reached the board and is cleanly standing by for its conversation has attached to that conversation (it did not fail to start), so if it later ends handing nothing over while another conversation still serves, its conversation still knows it had attached. The `no-board` fallback `{ place: 'stands-by', serving: {}, left: false }` in `placeOnceReached` does **not** emit `ASKS.attached`.

**What this makes impossible:**

- **Failing starts never record attaching.** A receiver that fails with `no-board`, `harness-process-unknown`, `not-granted`, `timeout <= 0`, `stopped` before arming, or `not-needed` at turn end never reaches either point, so a failing start never unlocks an endless request loop.
- **Displaced racers never overwrite the winner.** If two receivers of the same conversation race to arm, the loser's `waiter-armed` is not admitted; its first `whyItMustEnd(receiver)` returns `'newer-receiver'`, and in `servedInItsPlace` its next `placeOnceReached` sees either `serving.session === own.session` (returning `'newer-receiver'` and exiting) or, if the board is transiently unreachable, `{ place: 'stands-by', serving: {}, left: false }` (where `serving.session === undefined`, so `ASKS.attached` is not emitted). Either way, the loser never overwrites the winning receiver's id.
- **A standing-by receiver cannot false-trigger `ended-untold`.** `stands-by` is entered only when `isAnotherConversation(serving, own)` is true (`serving.session !== own.session`), so the member's record no longer holds an earlier ended receiver of this conversation.
- **No harness branches in the core.** `receiverWalk` emits `ASKS.attached` uniformly; `src/process-io.mjs` dispatches by the harness row's `conversations` field (`CONVERSATIONS_BY`):
  - `agy`: `{ says: agySays(...), attached: agyAttached(...) }`
  - `none` (`claude`, `pi`, `codex`): `{ says: async () => undefined, attached: async () => {} }`

### 3.3 Atomic, fail-open file write (`agyAttached`)

`agyAttached({ dataFolder, own })` in `src/agy/idle.mjs` writes the conversation's attached-receiver file:

- Validates `receiver` up front via `serialiseAttachedReceiver(receiver)` outside the fail-open filesystem `try/catch`, so programmer errors (invalid `BoardId`) fail loudly instead of being swallowed.
- If `dataFolder === undefined`, does nothing.
- Checks that `<dataFolder>/brain/<own>` exists (using the same existence check as `agySays`); if absent (`ENOENT`), does nothing, so it never creates stray folders when run outside agy or after a conversation is dismissed/deleted.
- Creates `scratch/` if needed, writes the serialised text to `${file}.${receiver}.tmp`, and atomically `rename`s it to `file`, making torn reads by concurrent `board-agy-hook` processes impossible.
- Catches filesystem errors (cleaning up the temp file best-effort) and returns quietly, so a scratch-file I/O error never crashes a running receiver or blocks message delivery.

### 3.4 Reading the conversation's attaching in hooks (`reachNow` and `board-agy-hook`)

- In `src/agy/reach-decision.mjs`, `reachNow` accepts optional `attached` (`string | null | undefined`):
  ```js
  const armed = (presence.session === here.conversation ? presence.receiver?.toString() : undefined) ?? attached ?? before?.armed ?? null;
  ```
  - Whenever `presence.session === here.conversation && presence.receiver !== undefined`, `presence.receiver` is always at least as fresh as `attached` (since `ASKS.attached` fires only after `whyItMustEnd` confirms `waiter-armed`, or on `stands-by` where `presence.session !== here.conversation`). Preferring `presence.receiver` for this conversation ensures a stale file (e.g., from a read-only scratch folder, an unset `ANTIGRAVITY_APP_DATA_DIR`, a future agy folder move, or the window between `waiter-armed` and `ASKS.attached`) never shadows a fresher arming on the member's record.
  - Whenever another conversation took the member's record (`presence.session !== here.conversation`), `attached` supplies this conversation's own attached receiver id instead of falling back to stale `before?.armed`.
  - When no file exists yet (e.g., before any receiver has attached, or when `ANTIGRAVITY_APP_DATA_DIR` was absent), `reachNow` degrades gracefully to `before?.armed ?? null`.
  - Across an agy restart (`isOfAnotherRun`), `kept` resets (`told = {}`, `inherited = task`), and the new run's receiver gets a fresh ULID (`BoardId.fresh`), so its id always differs from the previous run's id in the file.
- In `src/agy/hooks.mjs`, both `tellBesideTheNextCall` and `sendBackToStartReceiver` read `attached` from `attachedReceiverFile(event.artifactDirectoryPath)` via `io.readFile` (returning `undefined` on `ENOENT` or malformed content) and pass it to `reachNow`. This is one local file read beside `keptOf`, adding zero board calls.

### 3.5 Other harnesses

Checked against `AGENTS.md`:
- `claude`, `pi`, and `codex` each hold one session per process (`conversations: 'none'`). Their `effects.attached` is a no-op, their doors are untouched, and every guarantee they hold is unchanged.

## 4. What the change reaches

| Interface / state touched | Existing flows and consumers that meet it | Effect |
| --- | --- | --- |
| `ASKS.attached` in `src/receiver/receiver-asks.mjs` & `receiverWalk` | `src/receiver/receiver.mjs`, `src/process-io.mjs`, `test/support/values/receiver/walked.mjs`, `test/support/values/agy-process.mjs`, `test/receive-door.test.mjs`, `test/receiver*.test.mjs` | Walk yields one extra non-board ask (`ASKS.attached`) after first confirmed serve or standby; `boardAsks` filters it like `ASKS.serving`; `receiverAnswers` forwards to `effects.attached(receiver)`. |
| `CONVERSATIONS_BY` in `src/process-io.mjs` | `board-receive` for all four harnesses | Replaces `CONVERSATIONS_SAID_BY`; `agy` provides `{ says, attached }`, `none` provides no-ops. |
| `reachNow` in `src/agy/reach-decision.mjs` | `src/agy/hooks.mjs`, `test/reach-decision.test.mjs`, `test/support/values/agy-process.mjs` | Optional `attached` field; callers omitting it get identical fallback behavior. |
| `${artifactDirectoryPath}/scratch/agent-board-attached-receiver.json` | Written by `board-receive` (`agyAttached`), read by `board-agy-hook` (`attachedOf`) | Exclusive to one conversation; atomic rename prevents torn reads; fail-open on absence or corruption. |
| Docs (`ROADMAP.md`, `TECH_DEBT.md`, `KNOWN_LIMITATIONS.md`, `HARNESSES.md`, `EFFORTS.md`, `CHART.md`) | `node --run check:docs` | Closed entries removed; `KNOWN_LIMITATIONS.md` and `ROADMAP.md` links to the removed `TECH_DEBT.md` anchor removed cleanly so `check:docs` stays green. |

## 5. Acceptance criteria

- **ATTACH1 (pure attached-receiver core):** `attachedReceiverFile`, `attachedReceiverIn`, `serialiseAttachedReceiver`, and `parseAttachedReceiver` round-trip valid `BoardId`s, reject invalid ids on serialisation, and return `undefined` on corrupt JSON or non-ULID values on parse.
- **ATTACH2 (receiver walk emits `ASKS.attached` once when confirmed):** `receiverWalk` emits `{ ask: ASKS.attached, receiver }` once after the first `whyItMustEnd` passes in `served` or upon entering `stands-by` in `servedInItsPlace` with a reached board (`serving.session !== undefined`); never emits it on failed start, pre-arming stop/timeout, `not-needed`, immediate displacement by a newer receiver of the same conversation, or a `no-board` standby fallback after displacement; does not emit a second time if a standing-by receiver later takes over.
- **ATTACH3 (`reachNow` uses conversation's own `attached`):** When `presence` names another conversation, `reachNow` uses `attached` as `armed`, unlocking `isAnotherCause` when that receiver later ends with no message and preserving `lastReceiver` (`seen.armed !== seen.before`); when `presence` names `here.conversation` with a receiver, that fresh `presence.receiver` overrides any stale `attached` id; and when `attached` is `undefined`, it falls back cleanly to `before?.armed ?? null`.
- **ATTACH4 (multi-conversation simulation closes the exact debt scenario):** `agyProcess` wired to `ASKS.attached` reproduces the `TECH_DEBT.md` sequence (failed call -> receiver attaches -> another conversation takes the member's record before any hook of the first looks -> first receiver ends handing nothing over) — failing at baseline (first conversation left without a receiver) and passing after the fix (first conversation asks for a new receiver with nothing typed and serves once the other conversation closes), while all existing seeded runs pass.
- **ATTACH5 (filesystem and door boundary):** `agyAttached` writes atomically into `<dataFolder>/brain/<own>/scratch/agent-board-attached-receiver.json` when the conversation folder exists, writes nothing and creates no folder when `dataFolder` is unset or `brain/<own>` is absent, and fails open on unwritable directories; `board-receive` writes the file across the real `process-io` boundary when armed with `ANTIGRAVITY_APP_DATA_DIR`; and `board-agy-hook` (proven in `test/agy-hooks.test.mjs`) reads it via `io.readFile` even when another conversation holds the member's record.
- **ATTACH6 (docs, build, and effort record):** `ROADMAP.md`, `TECH_DEBT.md`, and `KNOWN_LIMITATIONS.md` entries removed; `EFFORTS.md` entry written; `CHART.md` reviewed; `dist/` rebuilt; `node --run check:docs` and the full gate pass.
