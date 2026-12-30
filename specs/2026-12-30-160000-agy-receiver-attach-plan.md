# Each agy conversation knows whether its own receiver attached: implementation plan

> **For agentic workers:** Execute this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the root-cause fix for `ROADMAP.md`'s "Each agy conversation knows whether its own receiver attached": each `agy` conversation's receiver records its attaching in that conversation's own scratch folder (`agent-board-attached-receiver.json`), and `board-agy-hook` reads it there instead of relying on the shared member record. Remove the closed entries from `ROADMAP.md`, `TECH_DEBT.md`, and `KNOWN_LIMITATIONS.md`.

**Architecture:** All rules live in pure cores: `src/agy/attached-receiver.mjs` (path, serialisation, fail-open parsing), `src/receiver/receiver-walk.mjs` (`ASKS.attached` emitted once when confirmed serving or standing by), and `src/agy/reach-decision.mjs` (`reachNow` taking `attached`). Filesystem I/O sits in `src/agy/idle.mjs` (`agyAttached`, atomic write-then-rename, fail-open), dispatched by `harness.conversations` in `src/process-io.mjs` (`CONVERSATIONS_BY`), and read in `src/agy/hooks.mjs` (`attachedOf`). `BOARD_FORM` and `ANSWER_VERSION` are unchanged; Claude Code, pi, and Codex keep identical behavior.

**Tech stack:** Node 24 ESM, `node --test`. No new dependency.

**Spec:** [`2026-12-30-160000-agy-receiver-attach-design.md`](2026-12-30-160000-agy-receiver-attach-design.md). Criteria `ATTACH1`–`ATTACH6` are defined there.

**Journal:** [`journal.md`](../efforts/2026-12-30-agy-receiver-attach/journal.md).

## Order and constraints

- **Order:** T1 → T2 → T3 → T4 → T5 → T6.
  - T1 (pure `attached-receiver.mjs` core + unit tests) has no prerequisites.
  - T2 (`ASKS.attached` in `receiver-asks.mjs`, `receiver-walk.mjs`, `receiver.mjs` + unit tests) has no prerequisites.
  - T3 (`reachNow` `attached` input + `agyProcess` simulation reproducing and closing the exact `TECH_DEBT.md` failure) depends on T2.
  - T4 (door & filesystem wiring: `agyAttached` in `src/agy/idle.mjs`, `CONVERSATIONS_BY` in `src/process-io.mjs`, `attachedOf` in `src/agy/hooks.mjs` + unit & door tests) depends on T1, T2, T3.
  - T5 (docs cleanup: `ROADMAP.md`, `TECH_DEBT.md`, `KNOWN_LIMITATIONS.md`, `HARNESSES.md` check + `node --run build`) depends on T4.
  - T6 (effort record: `EFFORTS.md` entry, `CHART.md` review, journal close, merge `main` if needed, final commit, full gate) is last.
- **Testing standard:** Follow `TESTING.md` and its fixtures. Every rule lives in a pure core and is tested in `*.test.mjs` with values and virtual clocks. Door tests (`*.integration.mjs`) prove translation and filesystem wiring without repeating core rule permutations. Every new/changed test is seen red before its fix (or falsified by a hand break pass at task end). Every test proving a criterion carries its ID (`ATTACH1`–`ATTACH6`) in its title.
- **Build & gates:** After changing `bin/`, `src/`, or `plugins/`, run `node --run build` and commit `dist/` with the change. Iterate on `node --run quick-gate` and targeted integration files (`test/agy-idle.integration.mjs`, `test/board-receive-command.integration.mjs`, `test/flows/agy.flow.mjs`); run `full-gate` once at the final commit.
- **Public repo:** No private project names, personal tools, or private paths in any committed file or commit message.

## Review focus

1. **No endless loop on failing starts:** A receiver that fails to start (`no-board`, `harness-process-unknown`, `not-granted`, `stopped` before arming) must never emit `ASKS.attached` (T2, T3).
2. **No race overwrite by displaced receiver:** A receiver whose `waiter-armed` is not admitted because a newer receiver of the same conversation armed first must exit without emitting `ASKS.attached` (T2).
3. **Atomic, fail-open I/O:** `agyAttached` must write via temp file + `rename` only when `<dataFolder>/brain/<own>` exists, and never throw out of the receiver on I/O errors; `attachedOf` must return `undefined` on `ENOENT` or corrupt JSON (T1, T4).
4. **One board op per hook preserved (`REACH10`):** `board-agy-hook` adds only one local file read (`attachedOf`) and zero board calls (T4).
5. **No stray doc anchors:** Removing the `TECH_DEBT.md` and `KNOWN_LIMITATIONS.md` entries must leave zero broken relative links (`node --run check:docs`) (T5).

---

### T1: Pure attached-receiver core (`ATTACH1`)

**Files:** create `src/agy/attached-receiver.mjs`, `test/agy-attached-receiver.test.mjs`.

**Produces:**

- `attachedReceiverFile(artifactDirectoryPath)`: returns `${artifactDirectoryPath}/scratch/agent-board-attached-receiver.json`.
- `attachedReceiverIn(dataFolder, session)`: returns `attachedReceiverFile(path.join(dataFolder, 'brain', session))`.
- `serialiseAttachedReceiver(receiver)`: validates `receiver` via `BoardId.parse(String(receiver))` and returns `JSON.stringify({ receiver })`.
- `parseAttachedReceiver(text)`: parses JSON object `{ receiver }` and validates `BoardId.parse(receiver)`, returning the id string, or `undefined` for non-JSON, non-object, missing `receiver`, or non-ULID `receiver`.

- [ ] Write failing unit tests in `test/agy-attached-receiver.test.mjs` covering `ATTACH1` (path helpers, round-trip of valid `BoardId` instance and ULID string, refusal on invalid id in `serialiseAttachedReceiver`, `undefined` on empty/corrupt/non-object/non-ULID inputs in `parseAttachedReceiver`).
- [ ] Implement `src/agy/attached-receiver.mjs`.
- [ ] Run `node --test test/agy-attached-receiver.test.mjs` and `node --run quick-gate` and confirm green.

---

### T2: `ASKS.attached` in `receiverWalk` and `receiverAnswers` (`ATTACH2`)

**Files:** modify `src/receiver/receiver-asks.mjs`, `src/receiver/receiver-walk.mjs`, `src/receiver/receiver.mjs`, `test/support/values/receiver/walked.mjs`, `test/support/values/agy-process.mjs`, `test/receive-door.test.mjs`, `test/receiver.test.mjs`.

**Produces:**

- `ASKS.attached = 'attached'` in `src/receiver/receiver-asks.mjs`.
- In `src/receiver/receiver-walk.mjs`:
  - One-shot `recordAttached` helper (tracked per `receiverWalk` invocation) yielding `{ ask: ASKS.attached, receiver }`.
  - Called in `served` right after the first `whyItMustEnd(receiver)` passes (before any `ASKS.next` or `ASKS.commit`).
  - Called in `servedInItsPlace` when `place === 'stands-by'` and `serving.session !== undefined` (before `ASKS.wait`); never called on the `no-board` fallback `{ place: 'stands-by', serving: {}, left: false }`.
  - Never called on failed start, `timeout <= 0`, `harness-process-unknown`, `not-needed`, `stopped`/`session-ended` before serving, or immediate displacement by a newer receiver of the same conversation (even if `placeOnceReached` meets `no-board` afterwards).
  - Emitted at most once even if a standing-by receiver later takes over (`takes`), or a serving receiver is displaced by another conversation, stands by, and takes over again.
- In `src/receiver/receiver.mjs`: `[ASKS.attached]: ({ receiver }) => effects.attached(receiver)` (defaulting `effects.attached` only where callers omit it? Better: provide `attached: () => {}` in `walked.mjs`, `receive-door.test.mjs`, and `process-io.mjs`, and call `effects.attached(receiver)` directly so missing wiring fails loudly).
- In `test/support/values/receiver/walked.mjs`: answer `ASKS.attached` via `observations.attached ?? (() => {})` and exclude `ASKS.attached` from `boardAsks` alongside `ASKS.serving`.
- In `test/support/values/agy-process.mjs`: answer `[ASKS.attached]: () => {}` as a no-op so `quick-gate` stays green at T2 (T3 wires `conversation.attached`).
- In `test/receiver.test.mjs`: update the `standingBy` ask-set assertion to include `ASKS.attached`.

- [ ] Write failing unit tests in `test/receiver.test.mjs` covering `ATTACH2`:
  - emits `ASKS.attached` once after first `whyItMustEnd` passes and before first `ASKS.next`;
  - emits `ASKS.attached` once when entering `stands-by` with `serving.session !== undefined`, and not a second time if it later takes over;
  - never emits `ASKS.attached` when immediately displaced by a newer receiver of the same conversation before serving, including when `placeOnceReached` meets `no-board` on the next iteration;
  - never emits `ASKS.attached` on `harness-process-unknown`, `not-needed`, `timeout <= 0`, or pre-arming `stopped`.
- [ ] Implement changes in `src/receiver/receiver-asks.mjs`, `src/receiver/receiver-walk.mjs`, `src/receiver/receiver.mjs`, `test/support/values/receiver/walked.mjs`, `test/support/values/agy-process.mjs`, `test/receive-door.test.mjs`, and update the `standingBy` ask-set assertion in `test/receiver.test.mjs`.
- [ ] Run `node --run quick-gate` and confirm green.

---

### T3: `reachNow` uses conversation's `attached` + multi-conversation simulation (`ATTACH3`, `ATTACH4`)

**Files:** modify `src/agy/reach-decision.mjs`, `test/reach-decision.test.mjs`, `test/support/values/agy-process.mjs`, `test/agy-messages-without-a-pause.test.mjs`.

**Produces:**

- In `src/agy/reach-decision.mjs`:
  - `reachNow(kept, { trigger, presence, here, started, prompts, attached })` computes:
    ```js
    const armed = (presence.session === here.conversation ? presence.receiver?.toString() : undefined) ?? attached ?? before?.armed ?? null;
    ```
  - JSDoc updated on `reachNow`, `seenNow`, and `@typedef Seen` to document `attached` and that `armed` comes from the member's record when it is about this conversation, and otherwise from the conversation's own record when present.
- In `test/support/values/agy-process.mjs`:
  - Each conversation tracks its own `attached` receiver id (written only by `[ASKS.attached]` of that conversation's receivers).
  - `asks(conversation, trigger)` passes `attached: conversation.attached` to `reachNow`.
  - Add a helper action on `agyProcess` (`endsReceiverQuietly(name)`) that flips that conversation's running receiver's `ASKS.process` answer to `{ stopped: true, sessionEnded: false }` so `receiverWalk` runs its real `waiterEnded` and exit path without a message, allowing the exact `TECH_DEBT.md` scenario (failed call -> receiver attaches -> another conversation takes the member's record before any hook of the first looks -> first receiver ends handing nothing over -> second conversation closes) to be driven deterministically.

- [ ] First, write the failing simulation test in `test/agy-messages-without-a-pause.test.mjs` (`ATTACH4`) reproducing the exact `TECH_DEBT.md` scenario WITHOUT passing `attached` to `reachNow` (or before wiring `reachNow`) and observe it fail (conversation A left without a receiver / member `deaf` after B closes).
- [ ] Write failing unit tests in `test/reach-decision.test.mjs` (`ATTACH3`) proving:
  - `reachNow` with `attached` sees the conversation's own attached receiver even while `presence` names another conversation, unlocking `isAnotherCause` after a failed call when that receiver ends without a message;
  - `reachNow` prefers a fresh `presence.receiver` for `here.conversation` over a stale `attached` id;
  - `reachNow` with `attached` keeps `seen.armed === seen.before` while a newly started task has not yet attached (`lastReceiver` stays `'runs'`), and transitions to `'ended-untold'` once it attaches and ends;
  - `reachNow` with `attached === undefined` falls back to `presence` / `before.armed`.
- [ ] Implement `attached` in `src/agy/reach-decision.mjs` and wire `ASKS.attached` + `conversation.attached` in `test/support/values/agy-process.mjs`.
- [ ] Run `node --test test/reach-decision.test.mjs test/agy-messages-without-a-pause.test.mjs test/agy-conversations.test.mjs` and `node --run quick-gate` and confirm green.

---

### T4: Filesystem and door wiring (`ATTACH5`)

**Files:** modify `src/agy/idle.mjs`, `src/process-io.mjs`, `src/agy/hooks.mjs`, `src/receiver/harness-rows.mjs` (JSDoc on `conversations`), `test/agy-hooks.test.mjs`, `test/agy-idle.integration.mjs`, `test/board-receive-command.integration.mjs`.

**Produces:**

- In `src/agy/idle.mjs`:
  - `agyAttached({ dataFolder, own })`: returns `async (receiver) => { ... }` that first validates `receiver` via `const text = serialiseAttachedReceiver(receiver)` outside the fail-open filesystem `try/catch`, then checks `dataFolder !== undefined` and `<dataFolder>/brain/<own>` exists, creates `scratch/` if needed, writes `text` to `${file}.${receiver}.tmp`, and atomically `rename`s to `file`; swallows filesystem errors (cleaning up the temp file best-effort) so a receiver never crashes over a scratch file.
- In `src/process-io.mjs`:
  - Replace `CONVERSATIONS_SAID_BY` with `CONVERSATIONS_BY`:
    - `agy: ({ env, own }) => ({ says: agySays({ dataFolder: env.ANTIGRAVITY_APP_DATA_DIR, own }), attached: agyAttached({ dataFolder: env.ANTIGRAVITY_APP_DATA_DIR, own }) })`
    - `none: () => ({ says: async () => undefined, attached: async () => {} })`
  - Pass `attached` in `receiverEffects` (`always`).
- In `src/agy/hooks.mjs`:
  - `attachedOf(io, event)`: reads `attachedReceiverFile(event.artifactDirectoryPath)` via `io.readFile`, parses with `parseAttachedReceiver`; returns `undefined` on `ENOENT` (and on malformed JSON via `parseAttachedReceiver`).
  - Pass `attached` to `reachNow` in both `tellBesideTheNextCall` and `sendBackToStartReceiver`.

- [ ] Write failing unit tests in `test/agy-hooks.test.mjs` (`ATTACH5`) proving `board-agy-hook` reads `agent-board-attached-receiver.json` from `artifactDirectoryPath/scratch/` when another conversation holds the member's record, degrades cleanly on `ENOENT` and corrupt JSON, and keeps `REACH10` (still one board op per hook).
- [ ] Write failing integration tests:
  - `test/agy-idle.integration.mjs` (`ATTACH5`): `agyAttached` writes the file when `brain/<own>` exists and leaves no `.tmp` file in `scratch/`, overwrites cleanly on a second receiver, writes nothing and creates no folder when `dataFolder` is unset or `brain/<own>` is absent, fails open when `brain/<own>` itself is read-only (`chmod 0o555` on `brain/<own>`), and rejects on an invalid `BoardId` (proving validation runs outside the fail-open `try/catch`).
  - `test/board-receive-command.integration.mjs` (`ATTACH5`): one sunshine boundary case proving an agy `board-receive` with `ANTIGRAVITY_APP_DATA_DIR` and an existing `brain/<session>` folder writes `agent-board-attached-receiver.json` whose `receiver` equals `(await criticsRecord()).waiter` once armed.
- [ ] Implement changes in `src/agy/idle.mjs`, `src/process-io.mjs`, `src/agy/hooks.mjs`, and update the `conversations` field JSDoc in `src/receiver/harness-rows.mjs`.
- [ ] Run `node --run quick-gate` and targeted integration tests (`node --test test/agy-idle.integration.mjs test/board-receive-command.integration.mjs`).
- [ ] Run `node --run build` and run `BOARD_COMMANDS_FROM=dist node --test test/flows/agy.flow.mjs` (if `agy` is installed) to verify real-harness flow green.

---

### T5: Documentation cleanup and build (`ATTACH6`)

**Files:** modify `ROADMAP.md`, `TECH_DEBT.md`, `KNOWN_LIMITATIONS.md`, `HARNESSES.md` (if any sentence still states hooks read attaching from the member's record alone), rebuild `dist/`.

**Produces:**

- Remove `### Each agy conversation knows whether its own receiver attached` from `ROADMAP.md`.
- Remove `## An agy conversation can be left without a receiver where another conversation's took its place unseen` from `TECH_DEBT.md`, and update `## What the board knows of agy's other conversations rests on files agy does not document` to note that `agyAttached` uses the same folder layout and falls back to the member's record if the folder layout moves.
- Remove `## With several agy conversations open, one can stop hearing the board until you type` from `KNOWN_LIMITATIONS.md`.
- Review `HARNESSES.md` (under `## agy`) and update if any sentence describes hooks reading attaching from the member's record alone.
- Run `node --run build` so `dist/` matches source.

- [ ] Apply doc edits and run `node --run build`.
- [ ] Run `node --run check:docs && node --run check:dist && node --run quick-gate` and confirm green.

---

### T6: Effort record, hand-break pass, and full gate (`ATTACH6`)

**Files:** modify `EFFORTS.md`, `CHART.md`, `efforts/2026-12-30-agy-receiver-attach/journal.md`.

- [ ] Perform the hand-break pass on every new/changed test (commit first, break each guarded behavior one by one, verify the named test goes red, restore, and record the breaks in the journal).
- [ ] Bring the branch level with `main` (`git merge main`), resolving any conflicts.
- [ ] Review `CHART.md` against the branch and set `reviewed_for` to `agy-receiver-attach`.
- [ ] Add the `### agy-receiver-attach — <date>` entry to `EFFORTS.md` (prose about what shipped and what was learned, linking `[design]`, `[plan]`, and `[journal]`).
- [ ] Close `efforts/2026-12-30-agy-receiver-attach/journal.md` (what shipped, what went wrong getting there, what was recorded for later).
- [ ] Commit everything, run `node --run quick-gate` and targeted integration tests, then run `node --run full-gate` (or the workstream's configured full-gate launcher) at the final commit.
