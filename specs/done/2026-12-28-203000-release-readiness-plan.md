# Ready for the next release: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** an agy session stays in reach however many messages reach it without a pause, every answer of `board` carries a
version, and `board post --help` says what form `--id` takes.

**Architecture:** whether a session needs a receiver of its own is judged by whether one is attached, and when agy's agent is
asked to start one is a pure table over what its last receiver does and the moment the hook runs at. The version is one
constant, added to every answer in the core that answers an invocation of `board`.

**Tech stack:** Node 24 or later, ES modules, `node --test`, eslint, esbuild for the committed `dist/`.

**Spec:** [`2026-12-28-203000-release-readiness-design.md`](2026-12-28-203000-release-readiness-design.md). Read it first: this
plan names files, contracts and checks, and doesn't repeat its reasons.

**Merges into:** `main`, from the base `b2d19c49e225edc63675448a1c50690e8e6aae2b`. **Journal:** `efforts/2026-12-28-release-readiness/journal.md`.

## Global constraints

- **The repository is public.** No private project name, personal tool or private path in code, documents or commit messages.
- **A rule lives in a pure core,** and unit cases hold it. The core that holds each new rule:

  | Rule | Core |
  | --- | --- |
  | whether a session needs a receiver of its own | `src/receiver/own-receiver.mjs` |
  | what the last receiver does, and when the agent is asked | `src/agy/reach-decision.mjs` |
  | the version, what it means, and whether a reader understands an answer | `src/answer-version.mjs` |

- **Tests follow [`TESTING.md`](../../TESTING.md)** and its fixtures. A subagent that writes or reviews a test is given that file. An
  integration or flow case is added only where this plan names one.
- **Comments and documents say what holds,** never what changed. No line numbers and no counts of things found.
- **`dist/` is committed.** A task that changes `bin/`, `src/` or `plugins/` runs `node --run build` and commits `dist/` with it.
- **Each command runs from the worktree's root.** `npm ci` first in a new checkout.
- **The board's stored form does not change,** so `BOARD_FORM` keeps its value and `test/stored-records-form.test.mjs` is not edited.
- **At most two runs of a real agy at once.** They time out on a loaded machine.
- Not in this work: releasing, tagging, pushing to `main`, and everything else in the queue.

**How each task is run.** Write the cases, see them fail for the reason they name, implement, see them pass, run
`node --run quick-gate`, commit. Then make one pass by hand over the cases that were never seen red: break the behaviour, see the
case fail, restore the hunk. Record in the journal each break and the assertion that failed. A criterion's baseline below
is what was observed on the commit this plan was written on; one marked *red first* is observed in the task's second step and recorded there.

## What the change meets

A reviewer of the whole branch reads each of these flows against the change, not only the diff.

| Interface changed | Existing flows that meet it |
| --- | --- |
| `ownPresence` answers more | agy's hooks, pi's turn-end receiver (`armingGrounds`), a receiver's place among conversations (`placeOf`), on both boards |
| `needsItsOwnReceiver` by attachment | pi's turn end while its next turn has begun, or where the last end was not recorded; agy at every trigger |
| agy is asked before any model call, and its turn is recorded before the hook reads | several conversations in one process, a conversation taken up in a new process after one that recorded no end, whose first request comes to nothing, a `/btw`, a turn begun by another background command, the filing of a turn that holds several messages |
| a hook of a turn decides from the record its own turn event left, with no second trip to the board | a board slow to answer: a call that gives up on its one operation asks nothing, and the next one asks |
| every answer gains a field | the start of a local forwarder, which reads `refused` and `why` of its own build's `board forward` (`refusalOfStart`) and so needs no number |
| every answer gains a field | `board keep`, which reads `board issue`, by hand and in `probes/release.mjs`; every test that compares an answer whole; documents that show an answer |
| `board keep` refuses an answer of another version | a credential kept in a file from an earlier build; an onboarding script that pipes `issue` into `keep` |

## Review focus

Inputs most likely to bite a user, each with the task whose case holds it.

1. **A receiver that is only late to renew its lease** must not be taken for one that ended: a second one would end it. Task 2.
2. **A message that arrives while a model call fails** must be read with nothing typed. Tasks 2 and 3.
3. **An agent that answers the message and leaves the request for later** must be asked again at its next call. Tasks 2 and 3.
4. **A credential kept from an earlier build** must be refused by `board keep` in words that say what to do. Task 4.
5. **An answer read by a program of an earlier or later version** must be told apart by equality alone, refusals and printed lines included. Task 4.

## Files

| File | Responsibility |
| --- | --- |
| `src/answer-version.mjs` (new) | the version, the sentences that state it, adding it to an answer, and reading an answer by it |
| `src/member-records.mjs`, `src/adapter.mjs` | `ownPresence` says whether a receiver is attached and whether it ended |
| `src/receiver/own-receiver.mjs` | the shared rule |
| `src/agy/receiver-task.mjs` | which receiver the agent started last, as the transcript tells it |
| `src/agy/reach-decision.mjs` | whose end the record holds, what the last receiver does, and the table |
| `src/agy/receiver-command.mjs`, `src/agy/member-brief.mjs` | the two requests, and the brief's wording |
| `src/agy/hooks.mjs` | facts in, request out |
| `src/command.mjs`, `src/subcommands.mjs` | the version added; the contracts; `--id`'s form |
| `src/thread-answers.mjs`, `src/member-list.mjs`, `src/forwarder/submission.mjs` | what `threads`, `thread`, `members`, `finish` and `reopen` print, each composed in one pure function |
| `src/nats/keeping.mjs` | reads an issued credential as any reader reads an answer |
| `test/answer-version.test.mjs` (new) | the version's rules and the held forms |
| `test/support/values/agy-process.mjs`, `test/agy-messages-without-a-pause.test.mjs` (new) | the simulated agy, and the runs of messages without a pause |

---

### Task 1: A session needs a receiver where none is attached for it

**Files:**
- Modify: `src/member-records.mjs`, `src/adapter.mjs` (the port's contract of `ownPresence`), `src/receiver/own-receiver.mjs`
- Modify: `test/support/values/agy-process.mjs` (its `presence()` gives the two facts the same way)
- Test: `test/member-record-operations.test.mjs`, `test/own-receiver.test.mjs`, `test/receiver.test.mjs`, `test/agy-hooks.test.mjs` (`reaching()`), `test/reach-decision.test.mjs` (`presentFor`)

**Interfaces:**
- Produces: `ownPresence(member)` resolves as before, with `receiverAttached: boolean` (`stateOf(...).waiterAttached`) and
  `receiverEnded: boolean` (the record holds `waiterEnded`), both always there, `false` with no record. Presence and both facts are
  read from one record at one moment.
- Produces: `needsItsOwnReceiver({ present, receiverAttached, session, harness }, here)`:
  - `session === here.session`: `!receiverAttached`.
  - otherwise as today: `true` where not present, else whether both name the same harness process.

| Criterion | What holds | Case | Baseline |
| --- | --- | --- | --- |
| R1 | the two facts, for an armed, an ended, a lapsed and an absent receiver, a live turn or not | `member-record-operations` | red first: the fields are absent |
| R2 | a session in a turn with nothing attached needs its own; one with a receiver attached does not | `own-receiver` | red first: `needsItsOwnReceiver` answers `false` for a present member |
| R3 | another session's member is judged by presence, as before | `own-receiver`, the existing cases | green; broken in the pass |
| R4 | pi's receiver at a turn's end arms where its session is in a turn with nothing attached | `receiver`, one new case | red first: it ends `not-needed` |

- [x] **Step 1: write the failing cases**

```js
test("a member's own presence says whether its receiver is attached and whether it ended, in a turn or not", async () => {
  // armed(START + 5000), then a turn started:
  assert.deepEqual(facts(await ops.ownPresence(critic)), { present: true, receiverAttached: true, receiverEnded: false });
  // once the lease has lapsed, with no end recorded, still in the turn:
  assert.deepEqual(facts(await ops.ownPresence(critic)), { present: true, receiverAttached: false, receiverEnded: false });
  // the same receiver armed again and its end recorded (`waiter-ended`), still in the turn:
  assert.deepEqual(facts(await ops.ownPresence(critic)), { present: true, receiverAttached: false, receiverEnded: true });
  // a member with no record:
  assert.deepEqual(await ops.ownPresence(builder), { present: false, receiverAttached: false, receiverEnded: false });
});

test('a session in a turn needs its own receiver where none is attached for it, and none where one is', () => {
  const inATurn = (receiverAttached) => ({ ...presentFor('session-b'), receiverAttached });
  assert.deepEqual([needsItsOwnReceiver(inATurn(false), here), needsItsOwnReceiver(inATurn(true), here)], [true, false]);
});
```

  For R4, in `test/receiver.test.mjs`, `presence` gives `{ present: true, receiverAttached: false, session, harness: HARNESS, receiver: EARLIER }`
  and the outcome is `['handed-over', ids(message)]`. The existing `presentHere` cases there gain `receiverAttached: true`.
- [x] **Step 2: see them fail.** `node --test test/member-record-operations.test.mjs test/own-receiver.test.mjs test/receiver.test.mjs`
- [x] **Step 3: implement.** Update the contract comments of all three source files; `own-receiver.mjs`'s says why its own session is judged by
  the receiver and another's by presence. `reaching()` in the hook cases takes `attached`, equal to `present` where a case does not say.
- [x] **Step 4: see them pass,** then `node --test test/board-port-local.integration.mjs` and
  `node --test test/nats-member-operations.integration.mjs`, whose cases read `ownPresence` on each real board.
- [x] **Step 5: build, quick gate, commit, break pass.**

### Task 2: agy's agent is asked at the model call that shows a message

**Files:**
- Modify: `src/agy/reach-decision.mjs`, `src/agy/receiver-task.mjs`, `src/agy/hooks.mjs`, `src/agy/receiver-command.mjs`, `src/agy/member-brief.mjs`
- Modify: `test/support/values/agy-process.mjs` (passes the new facts, records the turn before it asks)
- Modify: `src/agy/commands.mjs` (what `board-agy-hook --help` says of `pre-invocation` and `stop`), `docs/harnesses.md` (when agy's agent is asked)
- Modify: `HARNESSES.md` (agy's `PreInvocation` and `Stop` rows, what agy allows of send-backs, and what it holds after a failed turn)
- Test: `test/reach-decision.test.mjs`, `test/agy-receiver-task.test.mjs`, `test/agy-hooks.test.mjs`, `test/agy-receiver-command.test.mjs`, `test/event-answer.test.mjs`

**Interfaces:**
- Consumes: Task 1's `receiverAttached`, `receiverEnded`, `needsItsOwnReceiver`.
- Produces, in `receiver-task.mjs`: `lastStarted(steps) → { task: string, runs: boolean } | undefined`, in place of `receiverRuns`: the task of the receiver
  the agent started last, and whether agy has yet to say that it ended.
- Produces, in `reach-decision.mjs`:
  - `REACH_TRIGGERS = ['session-start', 'first-model-call', 'later-model-call', 'turn-end', 'failed-turn-end']`.
  - `seenNow(kept, { run, task, armed }) → { run, inherited, task, armed, before }`: what a hook has seen, from what the hook before it kept and what it reads now. `run` is the conversation
    in its agy process (`runKeyOf`), `task` the receiver task started last, and `armed` the record's receiver, each of the last two `null` where there is none.
    - With nothing kept, or kept by another run: `{ run, inherited: task, task, armed, before: null }`.
    - With the same task: as kept, with `armed` as it is now.
    - With another task: as kept, with `task` and `armed` as they are now, and `before: kept.armed`.
    - Where the agy process cannot be read, `run` is given undefined, not `runKeyOf`'s bare conversation id, and the kept run stands. A kept record without a run takes the first one read. So one failed look at a process that was read before never makes a running receiver an earlier one's.
  - `lastReceiver({ presence, here, seen, runs }) → 'runs' | 'ended-untold' | 'none'`, `runs` being `lastStarted`'s, false where there is none.
    - `'none'` where `runs` is false, or `seen.task === seen.inherited`: an earlier process started it.
    - `'ended-untold'` where the record is about this conversation, `receiverEnded`, and `seen.armed !== seen.before`, so that the one that ended is the one started last.
    - `'runs'` otherwise.
  - `reachDecision({ presence, here, trigger, now, last, seen, runs }) → 'start' | 'nothing'`: `'nothing'` where
    `needsItsOwnReceiver` is false or the table does not ask, then once for one cause against `last`, as today. The table is data:

```js
const ASKED_AT = Object.freeze({
  runs: [],
  'ended-untold': ['session-start', 'first-model-call', 'later-model-call', 'failed-turn-end'],
  none: REACH_TRIGGERS,
});
```

  - `isAnotherConversation` is no longer imported there. `countsAsPrompted` keeps its answer: a later call never counts.
- Produces, in `receiver-command.mjs`: `startInstruction(command)` for a session's start and a model call, and `stopInstruction(command)` for a turn's
  end. Both open with the text of today up to the command line; the first closes `Then go on with what you were doing.`, the second
  `Then end your turn.`
- `wasTold` goes, as `inherited` answers what it stood for. The conversation's own record gains `seen`, and keeps two requests: `told`, the latest one
  whichever hook made it, in place of `startTold`, and `stopTold`, the latest a turn's end made. A turn's end that asks writes both. `last` is `told` for a session's start and a model call, and `stopTold` for a turn's end, failed or not. Each hook that asks `reachDecision` computes it, and writes the record where it changed, whether or not it asks for a receiver.

| Criterion | What holds | Case | Baseline |
| --- | --- | --- | --- |
| REACH1 | each cell of the table: every last receiver at every trigger | `reach-decision` | red first: `later-model-call` is no trigger |
| REACH2 | a receiver whose lease lapsed and has no end recorded counts as running, its member present or not | `reach-decision` | red first with a member that is not present: today it is asked for |
| REACH3 | one that ended before it attached counts as running until agy says so, then is asked for | `reach-decision` | red first |
| REACH4 | a conversation that does not serve the member is asked for none while its own runs | `reach-decision`, `agy-hooks` A25 | green; broken in the pass |
| REACH5 | asked again once a receiver attached, a prompt or an answered message came, or the process is another, and not otherwise | `reach-decision` | green for the old triggers; the pass covers the new |
| REACH6 | a later model call asks, records nobody as prompted, and gives the request that lets the agent go on | `agy-hooks` | red first: it answers `{}` |
| REACH7 | a turn's end with the notice still to come answers `{}`; the same at the end of a turn that failed sends back | `agy-hooks` | red first: the first is sent back |
| REACH8 | a call asked while its receiver's end was still untold, which then fails before agy shows that end, is sent back | `reach-decision`, over `seenNow` | red first: there is no `seenNow` |
| REACH11 | a receiver an earlier agy process started counts as none, though the transcript tells no end of it: asked for at the first call, and again at the turn's end where that call failed or came to nothing, and after the next prompt | `reach-decision`, over `seenNow` | red in the pass: `inherited` left out |
| REACH12 | the call a turn's end sends the agent back to carries no second request, after an answer in plain text and after a failed call; a turn's end after a call whose request was left undone still sends back, once | `agy-hooks`, `stop` and then `pre-invocation` over one conversation's files | red in the pass: a turn's end that writes `stopTold` alone |
| REACH13 | a hook that cannot read its agy process leaves a running receiver running, before and after | `reach-decision` over `seenNow`, and one `agy-hooks` case with no `harnessProcess` | red in the pass: `runKeyOf` passed as `run` |
| REACH9 | a receiver the agent has started and that has not attached yet is not asked for again, though the record holds the end of the one before it | `reach-decision`, over `seenNow` | red first, as REACH8 |
| REACH10 | a model call and a turn's end ask on a board that answers their one write, the turn's record, and never a read | `agy-hooks` | red first: `{}` |

- [x] **Step 1: write the failing cases.** REACH1 is one table written by hand, not computed from `ASKED_AT`:

```js
const TRIGGERS = ['session-start', 'first-model-call', 'later-model-call', 'turn-end', 'failed-turn-end'];
const ASKED = {
  runs: ['nothing', 'nothing', 'nothing', 'nothing', 'nothing'],
  'ended-untold': ['start', 'start', 'start', 'nothing', 'start'],
  none: ['start', 'start', 'start', 'start', 'start'],
};
const own = { present: true, receiverAttached: false, session: 'conversation-b', harness: THIS_PROCESS };
const LAST_RECEIVER = {
  runs: { presence: { ...own, receiverEnded: false }, runs: true },
  'ended-untold': { presence: { ...own, receiverEnded: true }, runs: true },
  none: { presence: { ...own, receiverEnded: true }, runs: false },
};

test('agy is asked for a receiver by what its last one does and the moment its hook runs at', () => {
  for (const [does, facts] of Object.entries(LAST_RECEIVER)) {
    const answered = TRIGGERS.map((trigger) => reachDecision({ ...facts, here, trigger, now: at('r2', 2, 'run-1'), last: at('r1', 1, 'run-1'), seen: { run: 'run-1', inherited: null, task: 't2', armed: 'r2', before: 'r1' } }));
    assert.deepEqual(answered, ASKED[does], does);
  }
});

test('whose end the record holds is told by which receiver was attached while an earlier one was the last started', () => {
  const ended = (armed, seen) => lastReceiver({ presence: { ...own, receiverEnded: true, receiver: armed }, here, seen, runs: true });
  const run = 'run-1';
  const opened = seenNow(undefined, { run, task: null, armed: null });
  const first = seenNow(opened, { run, task: 't1', armed: 'r1' });
  const again = seenNow(first, { run, task: 't1', armed: 'r1' });
  const next = seenNow(again, { run, task: 't2', armed: 'r1' });
  const attached = seenNow(next, { run, task: 't2', armed: 'r2' });
  assert.deepEqual([ended('r1', first), ended('r1', again), ended('r1', next), ended('r2', attached)], ['ended-untold', 'ended-untold', 'runs', 'ended-untold']);
  const takenUp = seenNow(attached, { run: 'run-2', task: 't2', armed: 'r2' });
  assert.deepEqual([ended('r2', takenUp), ended('r2', seenNow(takenUp, { run: 'run-2', task: 't2', armed: 'r2' }))], ['none', 'none']);
});
```

  `toldAndStarted` in the hook cases gains the `seen` its conversation would have, so its receiver is this process's.
  The existing A25 case of `reach-decision` keeps the presences of another conversation, and moves its own absent conversation with a running receiver to
  `'nothing'`. The hook cases build a transcript with `receiverStarted()`, and give `Stop` an `error` field for a failed turn. The A11 case that a later call reads nothing, and the
  case that presence is read before the turn is recorded, state rules that no longer hold: REACH6 and REACH10 take their places.
- [x] **Step 2: see them fail.** `node --test test/reach-decision.test.mjs test/agy-hooks.test.mjs test/agy-receiver-command.test.mjs`
- [x] **Step 3: implement `reach-decision.mjs`,** then the two instructions, then the brief's last bullet: run the command in the background, do not wait
  for it, then do as the request says.
- [x] **Step 4: implement the hooks.** `preInvocationReach` gives `first-model-call` for `invocationNum` 0 and `later-model-call` above it.
  `sendBackToStartReceiver` gives `failed-turn-end` where the event carries a non-empty `error`. `recordsTurnAfterAnswer` and its comment go. The hooks hold no other condition.
- [x] **Step 5: see them pass,** with `test/agy-conversations.test.mjs`, whose every case must still hold.
- [x] **Step 6: update what says when the agent is asked:** the help of `board-agy-hook`, `docs/harnesses.md` and `HARNESSES.md`. Each says that any model call can ask, that a turn's end asks only
  where agy has nothing more to tell, or the turn failed, and that the need is judged by the receiver attached for the conversation. Then search the repository for `send-back`, `sent back`, `sends the agent back` and `start its receiver`, and
  set right each text the change makes false. In `HARNESSES.md`, state what agy does: ten send-backs in one turn, and the turn then ends; a message that arrives in a turn joins it as a model call; the
  end notice is added after the hooks are asked; after a failed turn it is held until its user types.
- [x] **Step 7: `node --test test/board-agy-hook-command.integration.mjs`, build, quick gate, `node --run check:docs`, commit, break pass.**

### Task 3: Messages without a pause, simulated and on the real agy

**Files:**
- Modify: `test/support/values/agy-process.mjs`, `test/support/values/scripted-model/script.mjs`, `test/flows/agy.flow.mjs`, `TESTING.md`
- Create: `test/agy-messages-without-a-pause.test.mjs`
- Test: `test/scripted-model.test.mjs`

**Interfaces:**
- Consumes: Task 2's triggers, `seenNow` and decision.
- Produces, in `agyProcess`: a turn is a run of model calls.
  - Each call asks the hooks, then takes in every notice that came before it, then answers. A notice that comes while a turn runs joins it as the next call.
    A call whose agent runs a tool is followed by another call: starting a receiver is one, and so is answering a message, which is a `board post`.
  - A turn's end that sends back is followed by a call of the same turn. After ten send-backs in one turn the turn ends whatever the hooks say.
  - `fails(name)` makes the conversation's next model call fail: nothing it showed is read, its turn ends as `failed-turn-end`, and where that does not send back,
    notices that have come are held until `prompts(name)`.
  - `sentBack` lists, a turn each, how often it was sent back.
  - `restartsWith` keeps the receiver tasks the transcript holds, those of the process that ended included, and none of their ends.
  - `opens(name, { answersInText: true })` makes an agent that answers a message shown with no request beside it in plain text, so no call follows; `postsAsAHookRuns()` makes such a message.
  - `opens(name, { leavesTheRequest: true })` makes an agent that answers a message alone and starts its receiver only at the next call.
- Produces, in `answerTo`: a turn with a tool's result, no frame to reply to and the receiver's request in what it was shown starts the receiver, where it answered `DONE`.

| Criterion | What holds | Case | Baseline |
| --- | --- | --- | --- |
| S1 | twenty messages, each posted as the last is read, are all read, a receiver runs, and no turn was sent back | new unit file | red in the pass: `later-model-call` taken out of both rows of `ASKED_AT` and `turn-end` added to `ended-untold`, so only a turn's end asks as it did: a turn sent back ten times |
| S6 | an agent that answers in plain text a message shown with no request beside it is sent back once, and a receiver then runs | new unit file | red in the pass: `turn-end` taken out of the `none` row |
| S2 | over seeded runs of posts, prompts, single failed calls and agy ended and taken up again, its first call failing, stopped with Escape and then prompted, or neither, no idle conversation is without a receiver, every message is read, and no turn is sent back ten times | new unit file | red in the pass: `failed-turn-end` taken out of the `ended-untold` row |
| S3 | the same as S1 for an agent that leaves the request for the next call | new unit file | red in the pass: the later call not asked |
| S4 | the model starts the receiver on a tool's result that carries the request | `scripted-model` | red first: `DONE` |
| S5 | real agy: twelve messages, each posted as the last is read, are all read, no turn's end asked for a receiver, nothing typed | `agy.flow` | observed on agy 1.6.4: a turn's end asks for each receiver, and at one tenth send-back or the next the session is left `deaf` (journal) |
| S7 | real agy: a message handed over during a model call that then fails is read, with nothing typed | `agy.flow` | red with the hook reading another field than `Stop`'s `error`: never read |

- [x] **Step 1: extend the simulation,** and see every case of `test/agy-conversations.test.mjs` hold on it before writing a new one.
- [x] **Step 2: write S1 to S4.** S2 draws each run's steps from a generator seeded by the run's number, which the failure names. A run never fails two calls in a row:
  a failed call is followed by a post that is read before the next failure.

```js
test('an agent that does as asked stays in reach through any run of posts, prompts, single failed calls and take-ups', () => {
  const wrong = Array.from({ length: 500 }, (_, seed) => ({ seed, left: leftWrongAfter(stepsOf(seed)) })).filter(({ left }) => left.length > 0);
  assert.deepEqual(wrong.slice(0, 3), []);
});
```

  `leftWrongAfter` gives one line for each of: no receiver runs, a message unread, a turn sent back ten times or more, a model call that carries two requests, and a receiver that ended because a newer one took its place.
  The simulated agent starts a receiver for each request a call carries, so a request too many shows. A wait inside a run that gives up is a line too. S2 runs once with one conversation and once with two at work in one process, for each agent.
- [x] **Step 3: see S4 fail as its baseline says, then all pass.** `node --test test/agy-messages-without-a-pause.test.mjs test/scripted-model.test.mjs`
- [x] **Step 4: write S5** in the reachability group of `test/flows/agy.flow.mjs`, after the resume case. For each of twelve posts, wait for its `read` fact before the next. Then
  assert that each was handed over once, that the member becomes `listening`, and that every request for a receiver since the first post, a
  line that holds `Start the agent board's receiver now: `, is a model call's: there is at least one, and as many as there are lines `Then go on with what you were doing.`, which only a model call says.
  The words are looked for anywhere in a line, as agy sets `Stop hook blocked termination: ` before what a turn's end asks.
  The case writes both by hand, as a flow imports nothing under `src/`, so a turn's end's request fails it however it is worded, and so does a change of either line. That check comes last, so the board of
  before fails on what it does and not on its words.
- [x] **Step 5: run it on the board of before and of now.** `BOARD_TEST_WATCHDOG_MS=120000 node --test --test-name-pattern='without a pause' test/flows/agy.flow.mjs`,
  first in a scratch worktree with `src/` and `plugins/` of the merge base, where it must fail, on a request that is no model call's, or earlier on a post that is never read, then here, where it passes. Then the whole file here.
  It is a real-system case, as only agy shows when it ends a turn: name it in TESTING.md, with the simulation's new abilities in the fixture's row.
- [x] **Step 6: quick gate, commit, break pass.**

### Task 4: Every answer of `board` carries its version, and `board keep` reads it

**Files:**
- Create: `src/answer-version.mjs`, `test/answer-version.test.mjs`, `test/nats-keeping.test.mjs`
- Modify: `src/command.mjs`, `src/subcommands.mjs`, `src/nats/keeping.mjs`, `src/thread-answers.mjs`, `src/member-list.mjs`, `src/records.mjs`, `src/forwarder/submission.mjs`, `src/local/threads.mjs`, `src/nats/threads.mjs`
- Modify: `test/support/places/run-board.mjs`, `test/support/places/local/forwarder-output.mjs`, `test/support/places/nats/installation.mjs`, and the cases that compare an answer whole
- Modify: `test/nats-doors.integration.mjs`, `test/flows/onboarding.flow.mjs` (hand `keep` the line `issue` printed, through `issued`)
- Modify: `docs/cli-reference.md`, `docs/local-and-nats.md` (where a credential is kept)
- Test: `test/self-explaining.test.mjs`, `test/board-command.test.mjs`

**Interfaces:**
- Produces, in `answer-version.mjs`:
  - `ANSWER_VERSION = 1`. Its comment holds the rule: when it rises, when it stays, and that a reader compares for equality.
  - `versioned(value) → { version: ANSWER_VERSION, ...value }`, whatever `version` the value has of its own.
  - `isUnderstood(answer) → boolean`: a JSON object whose `version` is `ANSWER_VERSION`.
  - `VERSION_SAID`, for `board --help`: `Each value carries "version", a whole number that says which form board's answers have. It rises when a field is taken away, renamed, left out
    at times where it was always given, or changes type or meaning; a field with a closed set of values (each named) gets a new one; or a subcommand, an option or a refusal's code is renamed or taken away. It stays when something is only added. A program compares it for equality with the number it
    was written for, ignores a field it does not know, and takes a refusal's code it does not know as a refusal.`
  - `VERSION_NOTED`, for each subcommand: `` Each value carries `version`, which `board --help` explains. ``
- `runCommand(args, io)` answers with its value versioned, and gives the subcommand an `io` whose `emit` prints a versioned value and which is otherwise the one it was given
  (`Object.create(io, …)`, so nothing is read from it before a subcommand asks). `runSingleCommand`, which the doors share, is not changed. A contract inside a refusal carries no version of its own.
- `notingTheVersion(rows) → rows`, in `answer-version.mjs`, adds `VERSION_NOTED` to each row's `prints`. `SUBCOMMANDS` is `commandTable(notingTheVersion({ … }))`.
- What a command prints is composed in one pure function each, so the held forms are made by what a board uses: `listingGiven({ threads, next, labels, asked })` (both boards' `threads`),
  `answerOfListing(page)`, `answerOfThread(posts)`, `answerOfMembers(members)`, `answerOfFinish(thread, marked)`, `answerOfReopen(thread, marked)`.
- `valueOf` and `linesSaid` give what `board` printed without its version, and throw where a value carries none. The NATS installation gains `issued(member, signingSeed) → Promise<string>`, the line
  `board issue` printed, for a case to hand to `keep` as it is.
- `issuedCredential(input) → string`, exported from `keeping.mjs`: the `credential` of the answer, any other field ignored.
  - Not JSON: refused as today.
  - Not understood: `bad-credential`, `` this is not an answer of `board issue` that this build reads: issue the credential again with `board issue` ``.
  - Understood, with no `member` or `credential`: `bad-credential`, as `shaped` says it.

| Criterion | What holds | Case | Baseline |
| --- | --- | --- | --- |
| V1 | an answer, a refusal, a bad invocation, a contract and an emitted line each carry `version: 1` first | `answer-version` | observed: `board post --help` prints `usage, does, prints, refuses` |
| V2 | a door's answer and contract carry none | `answer-version`, over `READ` and `STATE` | green; broken in the pass |
| V3 | `board --help` states the rule, and every subcommand's `prints` ends with the note, that of a row made for the case and given to `notingTheVersion` included | `self-explaining` | red first |
| V4 | the held forms | `answer-version` | red in the pass: rename `lastFrom` in `threadFor`; give `unread` as text; rename `successor` in a returned fact; add a member state |
| V5 | `isUnderstood` is false for another number, `"1"`, no version, a list and `null` | `answer-version` | red first |
| V6 | the real command prints it | `valueOf`, in every integration case that runs `board`, as it throws for a value with none | red first: once `valueOf` asks for it, before `runCommand` adds it |
| K1 | an issued credential of this version is taken, one with a field nobody knows included | `nats-keeping` | observed: `bad-credential`, `does not take version` |
| K2 | another number and no version are each refused with the words that say to issue again | `nats-keeping` | red first |
| K3 | a refusal of `board issue` piped in is refused `bad-credential` | `nats-keeping` | green; broken in the pass |
| K4 | what `issue` prints, `keep` takes, through the real commands | `nats-doors.integration`, its existing first case; elsewhere, the onboarding flow included, it is setup | red once `issue` prints a version and `keep` does not read it |

- [x] **Step 1: write the failing unit cases.** V4's held forms are written by hand and name no constant of the source but the number:

```js
const RAISE_IT = 'the form of an answer changed: where a reader written for the number before could be wrong, raise ANSWER_VERSION in src/answer-version.mjs, and write the new form here';
const HELD = {
  version: 1,
  threads: 'means:object next:text threads:list total:object',
  'threads total': 'threads:number unread:number',
  'a thread': 'effort:text filings:object finished:boolean first:text id:text kind:text last:text lastFrom:text participants:list project:text unread:number',
  'its filings': 'agent:number aside:number default:number unfiled:number',
  'a participant': 'effort:text id:text project:text retiredTo:text role:text since:text state:text',
  thread: 'posts:list',
  show: 'at:text attachments:list effort:text fields:object filedBy:text from:text id:text kind:text project:text recordedBy:text replyTo:text text:text thread:text to:text verifiedBy:text',
  'its facts, in a thread': 'answered:text delivered:text filed:object read:text returned:object undeliverable:object',
  filed: 'at:text by:text thread:text',
  returned: 'at:text means:text successor:text',
  undeliverable: 'at:text means:text since:text state:text',
  members: 'means:object members:list',
  'a member': 'effort:text files:object id:text project:text recorded:boolean retiredTo:text role:text since:text state:text',
  'its files': 'at:text seen:text',
  unreadable: 'id:text unreadable:text',
  post: 'id:text thread:text',
  read: 'read:text', finish: 'finished:text', reopen: 'reopened:text',
  'post, waiting': 'id:text means:text queued:text why:text',
  'read, waiting': 'means:text queued:text read:text why:text',
  'finish, waiting': 'finished:text means:text queued:text why:text',
  'reopen, waiting': 'means:text queued:text reopened:text why:text',
  heartbeat: 'present:boolean until:text',
  'heartbeat, absent': 'means:text present:boolean',
  'heartbeat, retired': 'means:text present:boolean retiredTo:text until:text',
  'heartbeat, absent and retired': 'means:text present:boolean retiredTo:text',
  'a refusal': 'refused:text why:text',
  'a post refused unconfirmed': 'id:text refused:text why:text',
  values: {
    kind: 'aside conversation unfiled',
    state: 'deaf listening offline working',
    queued: 'no-forwarder unreachable',
    verifiedBy: 'credential grants-alone os-user recorded',
    filedBy: 'agent aside default unfiled',
  },
};
```

  Each is what an answer with all it can carry prints, field by field, by name and type, as read back from its JSON, without `version`, which V1 holds. A post in a thread is `show`'s with `facts` beside it, held by comparing the
  two. An undeliverable fact's `state` is one of the member's. The `values` are what the cores give: a state from `stateOf` over a record of each, a kind from `threadFor`
  over a thread of each, and the source's list of each set, so a value added there fails here. `src/records.mjs` exports the two sets that have no list yet: `QUEUED_REASONS`, the keys of its
  `QUEUED_MEANINGS`, and `MEMBER_STATES`, those of `STATE_MEANINGS`. The answers are made from posts and facts by `newPost`, `newFact`, `threadFor`, `threadShown`, `threadsShown`,
  `factAnswer`, `factsAnswered`, `memberListOf`, `withStates`, `answerOfPost`, `answerOfRead`, `answerOfPresence`, `withRetirement` and the functions above. No port is written for the case. Where the source shows a field this list lacks, the list is what is wrong: correct it from the source's contract, once, before the first green run.
  K1 to K3 are cases of `issuedCredential` over text written by hand.
- [x] **Step 2: see them fail.** `node --test test/answer-version.test.mjs test/self-explaining.test.mjs test/nats-keeping.test.mjs`
- [x] **Step 3: extract the composed answers,** with the unit and port suites green, as a commit of its own.
- [x] **Step 4: add the version** in `runCommand`, in `issuedCredential` in the same commit, in the contracts, `keep`'s `bad-credential` included, and in `facts`' help: `{ version } alone for a message the board does not hold or <id> may not read`.
- [x] **Step 5: bring the tests' readers over.** `valueOf` and `linesSaid` first; then the unit cases that compare what `runCommand` answers whole. No integration case is added.
- [x] **Step 6: the reference.** Its output contract says that every value carries the version and how to read it, and that an unknown message's facts are the version alone. The rows go on showing what is particular to each command.
  Upgrading says that a credential kept from a build whose answers carry another version, or none, is issued again.
- [x] **Step 7: run** the quick gate, `node --run check:docs`, and each integration file that imports a changed fixture, one at a time; then build,
  `BOARD_COMMANDS_FROM=dist node --test test/flows/onboarding.flow.mjs`, commit, break pass.

### Task 5: `board post --help` says what form `--id` takes

**Files:**
- Modify: `src/subcommands.mjs` (`post`'s `does`), `docs/cli-reference.md` (the `post` row)
- Test: `test/self-explaining.test.mjs`

The sentence, in place of `--id is the id to post under:`:
`--id is the id to post under, a ULID in capitals: 26 characters, the digits and the letters A to Z without I, L, O and U, the first no higher than 7, for example 01ARYZ6S41TSV4RRFFQ69G5FAV; without it the board makes one.`
Then, as today: posting again under it is the same post.

| Criterion | What holds | Case | Baseline |
| --- | --- | --- | --- |
| I1 | the example read out of the help is an id the board takes | `self-explaining` | observed: the help says nothing of a ULID |
| I2 | what the help says of the form is so: each letter it leaves out, a first character of 8, 25 characters and small letters are each refused | `self-explaining` | the pass: allow `U` in `ULID_SOURCE` |

- [ ] **Step 1: write the case and see it fail**

```js
test('board post --help says what form --id takes, with an example the board takes', async () => {
  const { value: { does } } = await runCommand(['post', '--help'], REACHES_NOTHING);
  const [, example] = /for example ([0-9A-Z]+)/.exec(does) ?? [];
  assert.equal(BoardId.parse(example).toString(), example);
  assert.match(does, /a ULID in capitals: 26 characters, the digits and the letters A to Z without I, L, O and U, the first no higher than 7/);
  for (const wrong of [...'ILOU'].map((letter) => example.slice(0, -1) + letter).concat(`8${example.slice(1)}`, example.slice(1), example.toLowerCase())) {
    assert.throws(() => BoardId.parse(wrong), (error) => error.code === 'bad-record', wrong);
  }
});
```

- [ ] **Step 2: write the sentence and the row, see it pass, build, quick gate, `check:docs`, commit, break pass.**

### Task 6: The record, and a branch ready to merge

**Files:** `EFFORTS.md`, `TODOS.md`, `KNOWN_LIMITATIONS.md`, `TECH_DEBT.md`, `CHART.md`, the effort's journal, both spec files.

| Criterion | What holds | Check |
| --- | --- | --- |
| E1 | the queue holds none of the three entries this work closes | `grep -nE 'ten messages without a pause|what form .--id. takes|answers carry no version' TODOS.md` prints nothing, exit 1; it prints three headings before |
| E2 | the documents hold | `node --run check:docs`, exit 0 |
| E3 | the branch is level with `main` | `git merge-base --is-ancestor main HEAD`, exit 0 |
| E4 | the full gate passes at the final commit | `node --run full-gate`, or the command an orchestrator's brief gives for it, once, exit 0 |

- [x] **Step 1: merge `main`** where it has moved, and resolve here.
- [x] **Step 2: have the whole branch reviewed** by a fresh reviewer, given the design, this plan, `TESTING.md` and the table under "What the change meets": the diff, and each flow in that table. It reads each
  integration or flow case added or edited beside the unit cases of the same rules, and names each that a unit case proves or could prove. Repeat until a pass finds nothing meaningful.
- [x] **Step 3: the queue.** Remove from `TODOS.md` the entries "An agy session handed ten messages without a pause stops listening", "`board post --help` does not say what form `--id` takes" and
  "The board's answers carry no version". Narrow "An agy model call that fails as a message arrives can leave its session without a receiver" to what remains: one failed call is recovered from, and the session
  is left without a receiver only where the call its turn's end then sends it back to fails as well.
- [x] **Step 4: read again what users are told.** In `KNOWN_LIMITATIONS.md`: "An agy session whose turn failed can leave a message until you type", "A member can show as working after its turn has ended" and
  "A new agy or Codex session is out of reach until its first prompt"; in `TECH_DEBT.md`, the entries they link, and "Failed looks at a live agy process can leave its session deaf until the next prompt". Each stays, reworded only where the new behaviour makes a sentence false. The gap this work closes gets no entry.
- [x] **Step 5: archive.** Move both spec files to `specs/done/` and set right each link that then breaks.
- [x] **Step 6: `EFFORTS.md`** gains `### release-readiness — <date>` under its month, in the shape its header gives: what it delivered, what it learned, and the line linking design, plan and journal.
- [x] **Step 7: `CHART.md`.** Rewrite what no longer holds, and set `reviewed_for` to `release-readiness`.
- [x] **Step 8: close the journal** with what shipped, what went wrong on the way, and what was recorded for later and where. Under `## After the merge`, only what is owed on `main`, if anything is.
- [x] **Step 9: commit, quick gate, then the full gate once.** Leave the branch ready, and stop: whoever ships it merges it.
