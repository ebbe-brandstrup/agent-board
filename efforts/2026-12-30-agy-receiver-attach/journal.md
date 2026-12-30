# agy-receiver-attach: journal

Goal: Design, plan, and deliver the root-cause fix for `ROADMAP.md`'s "Each agy conversation knows whether its own receiver attached", removing the linked entries from `ROADMAP.md`, `TECH_DEBT.md`, and `KNOWN_LIMITATIONS.md` when the work ships.

## 2026-12-30: root cause and approaches weighed

**Root cause confirmed in code.** In `src/agy/reach-decision.mjs`, `reachNow` derives a conversation's last attached receiver from the member's single record (`presence`):

```js
const armed = presence.session === here.conversation ? presence.receiver?.toString() ?? null : before?.armed ?? null;
```

Because a member's record holds only one receiver (the last to attach across all conversations), if conversation A's receiver `r2` attaches and conversation B's receiver `r3` takes the member's record before any hook of A runs, A's hooks never learn that `r2` attached. `now.armed` stays `r1`, so if `r2` later ends handing nothing over (e.g., after a failed model call where `prompts` did not increase), `isAnotherCause` returns `false` and conversation A is left without a receiver until its user types.

**Approaches weighed:**

1. **Per-conversation scratch file in agy's conversation folder (chosen).** Write `{ receiver }` atomically to `<ANTIGRAVITY_APP_DATA_DIR>/brain/<conversationId>/scratch/agent-board-attached-receiver.json` from `board-receive` once the receiver has attached (confirmed armed on the member's record, or entered `stands-by` for another conversation of the same process), and read it from `${event.artifactDirectoryPath}/scratch/agent-board-attached-receiver.json` in `board-agy-hook`.
   - **Why it won:** Literally keeps each conversation's attaching where only that conversation writes; lives beside the three other per-conversation hook files (`agent-board-kept-by-hooks.json`, `agent-board-turn-starts.json`, `agent-board-read-through.json`); adds zero board round-trips (preserving `REACH10` one-op-per-hook), zero NATS load, zero `BOARD_FORM` bump, and zero changes to `MemberRecord` or other harnesses; works inside the real-harness macOS sandbox (`test/flows/agy.flow.mjs`); and is automatically deleted by agy when a conversation is deleted or `/btw` is dismissed.
   - **Trade-off accepted:** Relies on `ANTIGRAVITY_APP_DATA_DIR/brain/<conversationId>` matching `event.artifactDirectoryPath`, which `agySays` and `agyIdleness` in `src/agy/idle.mjs` already rely on (tracked in `TECH_DEBT.md` under "What the board knows of agy's other conversations rests on files agy does not document"). Degrades gracefully: when the file is absent (e.g., `ANTIGRAVITY_APP_DATA_DIR` unset or no receiver attached yet), `reachNow` falls back to `presence` / `before.armed`.

2. **Per-conversation map in `MemberRecord` on the board (rejected).** Storing `attached: Record<SessionId, BoardId>` on `MemberRecord` avoids relying on agy's data folder layout, but bumps `BOARD_FORM` for all boards, pushes agy-only multi-conversation state and eviction caps into the shared record of all four harnesses, and remains shared state written by all conversations.

3. **Per-conversation file in `config.stateFolder` (rejected).** Avoids relying on agy's data folder layout and avoids bumping `BOARD_FORM`, but writes to `config.stateFolder` are blocked with `EPERM` inside the macOS sandbox in `test/flows/*.flow.mjs` (recorded in `TECH_DEBT.md` under "No flow of a real harness shows a read being kept"), requires stale-file GC, and splits agy's per-conversation files across two folders.

**Key design decisions:**

- **When `ASKS.attached` fires in `receiverWalk`.** Emitted at most once per receiver walk: either right after the first `whyItMustEnd(receiver)` passes in `served` (confirming `ASKS.armed` admitted this receiver on the member's record, so a receiver immediately beaten by a newer receiver of the same conversation cannot overwrite the winner's file), or when entering `stands-by` in `servedInItsPlace` (confirming the receiver reached the board and is standing by for another conversation of the same process, so a receiver that stands by and later ends handing nothing over is still known to have attached). Never emitted when a receiver fails to start, ends before arming, or is displaced before serving.
- **No harness branches in the core.** `receiverWalk` yields `{ ask: ASKS.attached, receiver }` uniformly; `src/process-io.mjs` dispatches by `harness.conversations` (`CONVERSATIONS_BY`: `agy` writes the scratch file, `none` is a no-op). Claude Code, pi, and Codex keep identical behavior.
- **Atomic write-then-rename + fail-open.** `board-receive` and `board-agy-hook` run concurrently, so writing to `<file>.<receiver>.tmp` and renaming into place makes torn reads impossible. `agyAttached` checks that `<dataFolder>/brain/<own>` exists before writing (never creating stray folders) and swallows filesystem errors so a scratch-file failure never crashes a receiver.

## 2026-12-30: fresh reviewer 1 on design and plan

Two meaningful findings and four nits, all incorporated:

- **Displaced racer meeting `no-board` in `placeOnceReached`.** A receiver displaced before serving loops to `placeOnceReached`, whose `no-board` fallback returns `{ place: 'stands-by', serving: {}, left: false }`. Calling `recordAttached()` unconditionally on `place === 'stands-by'` would let the displaced loser overwrite the winner's file. Fixed: `stands-by` emits `ASKS.attached` only when `serving.session !== undefined` (board actually reached and naming another serving conversation), pinned by a unit test in `test/receiver.test.mjs`.
- **Redundant integration test removed (`TESTING.md`).** `attachedOf` in `src/agy/hooks.mjs` uses the existing `io.readFile` boundary already exercised by `test/board-agy-hook-command.integration.mjs`. Removed the proposed case there; unit coverage in `test/agy-hooks.test.mjs` proves hook wiring, `test/agy-idle.integration.mjs` proves `agyAttached` filesystem I/O (with `chmod 0o555` on `brain/<own>` itself), and one sunshine case in `test/board-receive-command.integration.mjs` proves `CONVERSATIONS_BY.agy.attached` wiring.
- **Nits incorporated:** validate `receiver` with `serialiseAttachedReceiver` before the fail-open filesystem `try/catch`; update stale JSDoc on `seenNow` and `@typedef Seen`; drive `endsReceiverQuietly` in `agyProcess` through `ASKS.process` (`{ stopped: true, sessionEnded: false }`) so the real walk exit runs; mention `agyAttached` and its fallback in `TECH_DEBT.md`'s agy data-folder entry.

## 2026-12-30: fresh reviewer 2 on design and plan

Two meaningful findings and two nits, all incorporated:

- **`reachNow` precedence reversed so a stale `attached` file never shadows a fresher `presence.receiver`.** Changed to `(presence.session === here.conversation ? presence.receiver?.toString() : undefined) ?? attached ?? before?.armed ?? null`. Since `ASKS.attached` fires only after `whyItMustEnd` confirms `waiter-armed` (or on `stands-by` where `presence.session !== here.conversation`), `presence.receiver` for `here.conversation` is always at least as fresh as `attached`, so read-only scratch folders, unset `ANTIGRAVITY_APP_DATA_DIR`, future agy layout moves, or hooks running between `waiter-armed` and `ASKS.attached` cannot shadow a fresher arming.
- **T2 sequencing keeps `quick-gate` green.** Included `test/support/values/agy-process.mjs` (no-op `[ASKS.attached]` handler in T2, wired to `conversation.attached` in T3) and updating the `standingBy` ask-set assertion in `test/receiver.test.mjs` in T2.
- **Nits incorporated:** tighten `test/agy-idle.integration.mjs` (no `.tmp` leftover; invalid `BoardId` rejects outside fail-open `try/catch`) and `test/board-receive-command.integration.mjs` (written `receiver` equals `(await criticsRecord()).waiter`); update `conversations` JSDoc in `src/receiver/harness-rows.mjs`; test both `BoardId` instance and ULID string in `test/agy-attached-receiver.test.mjs`.

## 2026-12-30: fresh reviewer 3 finds no meaningful findings; planning complete

Fresh reviewer 3 returned no meaningful findings left to incorporate across correctness, races, architecture, `TESTING.md` layer boundaries, and doc completeness. Four implementation nits to keep in mind during build:

1. In `serialiseAttachedReceiver`, serialise the parsed `BoardId` (`BoardId.parse(String(receiver)).toString()`) so an object with a `toString()` cannot serialise as `{}`.
2. In T2, add a temporary `attached: async () => {}` in `src/process-io.mjs` (replaced by `CONVERSATIONS_BY` in T4) if any integration test is run between T2 and T4.
3. In `test/support/values/agy-process.mjs`, pass `receiver` into `answers` in `run()` so `[ASKS.attached]` updates `receiver.of.attached` and `[ASKS.process]` reads `receiver.stopped`, and keep `conversation.attached` intact across `restartsWith(name)` so seeded runs exercise the stale-file-after-restart path.
4. In `test/agy-idle.integration.mjs`, restore `chmod(0o755)` on `brain/<own>` in a `finally` block so scratch teardown removes it cleanly, and keep the invalid-`BoardId` check there to one assertion.

## 2026-12-30: closed

**What shipped:**
- Pure core `src/agy/attached-receiver.mjs` (`attachedReceiverFile`, `attachedReceiverIn`, `serialiseAttachedReceiver`, `parseAttachedReceiver`), tested in `test/agy-attached-receiver.test.mjs` (`ATTACH1`).
- `ASKS.attached` in `src/receiver/receiver-asks.mjs`, `src/receiver/receiver-walk.mjs`, and `src/receiver/receiver.mjs`, emitted once when confirmed serving or standing by on a reached board (`serving.session !== undefined`), tested in `test/receiver.test.mjs` (`ATTACH2`).
- `reachNow` `attached` input in `src/agy/reach-decision.mjs` (preferring `presence.receiver` for `here.conversation`, then `attached`, then `before.armed`), tested in `test/reach-decision.test.mjs` (`ATTACH3`) and `test/agy-messages-without-a-pause.test.mjs` (`ATTACH4` reproducing the exact `TECH_DEBT.md` failure at baseline and proving it closed).
- `agyAttached` in `src/agy/idle.mjs`, `CONVERSATIONS_BY` in `src/process-io.mjs`, and `attachedOf` in `src/agy/hooks.mjs`, tested in `test/agy-hooks.test.mjs`, `test/agy-idle.integration.mjs`, and `test/board-receive-command.integration.mjs` (`ATTACH5`).
- Closed entries removed from `ROADMAP.md`, `TECH_DEBT.md`, and `KNOWN_LIMITATIONS.md`; `TECH_DEBT.md`'s agy data-folder entry updated; `EFFORTS.md` and `CHART.md` updated; `dist/` rebuilt (`ATTACH6`).

**Verification and hand-break pass:**
- Seen red at baseline before the fix: `ATTACH2` (serving & standby emit `ASKS.attached`: `[]` vs `[BoardId]`), `ATTACH3` (`isAnotherCause` with `attached`: `[[ 'brief' ], [ 'request' ], []]` vs `[[ 'brief' ], [ 'request' ], [ 'request' ]]`), `ATTACH4` (conversation A left with `[]` instead of `['A']` receivers), `ATTACH5` (`board-agy-hook` returned `{}` instead of `continue`).
- Hand-break pass on remaining tests (all restored and re-verified green):
  - `parseAttachedReceiver` returning raw string without `BoardId.parse` → `ATTACH1` failed (`'' !== undefined`).
  - `stands-by` calling `onAttached()` without `serving.session !== undefined` → `ATTACH2` displaced-racer `no-board` test failed (`[attached]` vs `[]`).
  - `reachNow` giving `attached` precedence over fresh `presence.receiver` → `ATTACH3` precedence test failed (`'r1' !== 'r2'`).
  - `agyAttached` writing wrong ULID inside `try/catch` → `ATTACH5` failed in both `test/agy-idle.integration.mjs` (`'01JDQ0000000000000000R9999' !== '01JDQ0000000000000000R0001'`) and `test/board-receive-command.integration.mjs` (`'01JDQ0000000000000000R9999' !== '<waiter>'`).

**What went wrong getting there:**
- First draft of `ATTACH4` posted a message before the failed call, which bumped `prompts` in the send-back call and passed at baseline; testing at baseline caught it immediately and led to reproducing the exact zero-message quiet receiver exit into a failed call.
- Running `board-receive-command.integration.mjs` inside the default sandbox stalled because `natsServerPerFile()` binds a loopback port; running it unsandboxed succeeded in 2.7 s.

**What was recorded for later:**
- Nothing new; the existing `TECH_DEBT.md` entry for agy's undocumented data-folder layout now also notes `agyAttached` and its fallback to the member's record.
