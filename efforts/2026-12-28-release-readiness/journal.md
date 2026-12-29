# release-readiness: journal

Goal: get the board ready for its next release with three things its owner chose: an agy session stays in reach however
many messages reach it without a pause; the board's answers carry a version; `board post --help` says what form `--id` takes.

## 2026-12-28: what makes an agy session stop listening

**Reproduced on agy 1.6.4,** with the scripted model, from a scratch copy of the repository whose hooks logged each event.
Messages were posted one after another, each as the one before was read.

- One turn never ended. Each message reached it inside the turn, as one more model call (`invocationNum` above 0), and each
  turn's end sent the agent back to start the next receiver. At `executionNum` 10 agy ended the turn whatever the hook said.
- The count starts again with the next turn. The first time, a message's receiver had already ended, so agy began a new
  turn at once with `executionNum` 0, and the session went on. The second time none had, and the session stayed `deaf`.
- An agent that does all it is asked, answering and starting the receiver together, spends one send-back a message too.

**Why the model call that shows a message asks for nothing.** `PreInvocation` asks only at a turn's first call. Lifting that
alone changed nothing: the hook judges by whether the member is present, and a member in a turn is present, receiver or not.

## 2026-12-28: the candidate, measured

Ask at every model call, judged by whether a receiver is attached; and at a turn's end ask nothing where agy has yet to show
its agent the end of a receiver, since agy shows it in a turn it begins for it, whose first call asks.

- Messages without a pause, the agent answering and starting the receiver in one response: 19 read, no send-back. Starting it
  after its answer: 15 read, none. With a model that takes 1.5 s: 8 and 6 read, none. Each shown once.
- An agent that starts a receiver only when a turn's end asks, ignoring what it is told beside a message: 11 read, a
  send-back for each. No asking helps an agent that does not do what it is asked.
- **A turn that failed is different.** With a message's receiver ended during a call that failed, holding back at the turn's end
  left the session `deaf` and the message unread. agy keeps a notice back after a failed turn (`TECH_DEBT.md`, "agy drops a
  message handed over while it ends a failed turn"). With the turn's end asking as it does today, the message was read.
  The event says which it is: `terminationReason` `ERROR`, and `error` not empty.

The runs were made on a heavily loaded machine, load average 70 to 137, so their message counts say nothing of speed.

**Seen beside it:** in these runs the harness fixture's sandbox refused the board's state folder (`EPERM: operation not
permitted, mkdir '…/state'`), so a read the board does not answer at once cannot be kept there. It touches the tests alone.

## 2026-12-28: choices

- **Asking for the receiver: in the hook, not in the wake's text,** which `TODOS.md` suggested. The wake is printed by a
  receiver that cannot see whether its conversation needs another, and a receiver that ends without a message prints no wake.
  The text of a wake is also what the agent is told to take as a teammate's words. The hook sees the need and speaks as the board.
- **Versions: a number in every answer is what the design recommends.** The owner chooses at approval.
- **Found by reading:** `board keep` takes exactly `{ member, credential }`, so it would refuse what `board issue` prints once
  that carries a version. The design has it take the version.

## 2026-12-28: a first reader of the design

Each of its findings held, and each changed the design.

- **The facts were not all read.** The candidate took a receiver that is not attached for one that had ended, so one late to renew
  looked ended. The member's record already says that a receiver ended. With that fact the table has three rows, and the special case
  for a conversation that does not serve the member falls out of it.
- The shared rule reaches pi, which starts a receiver at each turn's end, and neither Claude Code nor Codex.
- A failed turn's end no longer asks while a receiver is about to attach: a second one would end the first.
- One failed call is recovered from, a second in a row is not, so the simulated run is held to that.
- The held answers are made by the cores that make them; a port written for the test would compare the test with itself.
- `board keep` keeps the rules the design sets for every reader, an answer with no version refused included.
- **A message that lands while the hook runs** is shown with no request beside it. Seen in one measured run (a hook that ended at
  26.65 s asked nothing, and the call it was for answered a message). The design says why this cannot add up to ten.

**The revised table, run against the real agy:** 13 and 9 messages without a pause, no send-back, each shown once; and the message that
came during a failed call was read.

## 2026-12-28: the design is approved

The owner approved the design, with a version number in every answer. Lost: a `board version` command, which a reader must ask again to
notice an upgrade, and a version named by the caller, which adds an option to every subcommand.

## 2026-12-28: the plan

- **`board keep` changes in the task that adds the version,** not in one of its own: between the two, `board keep` would refuse what
  `board issue` prints.
- **The end of a failed turn is a trigger of its own,** and what the last receiver does is one of three values, so agy's rule is a table held as
  data with no condition beside it.
- **What `threads`, `thread`, `members`, `finish` and `reopen` print is composed in pure functions first.** Part of it is composed in the subcommands and,
  the same twice, in the two boards' reads, where the held forms could only be reached through a port written for the test.
- **Baselines seen:** `board post --help` names no ULID and carries no version, and `board keep` refuses a field `version`
  (`an issued credential does not take version`).

## 2026-12-28: a first reader of the plan

- **The rule guessed whose end the record held.** It took an end for the last started receiver's where another receiver had been attached at the
  last request. Two sequences broke it: a call asked before agy had told of the end, which then failed, left the session deaf; and a receiver started without
  being asked, not attached yet, was asked for again, which would end it. Another condition would have handled one of them. The hooks now
  keep which receiver was attached while an earlier one was the last started, so the two sources are compared by identity and no request plays a part.
- **That form, run against the real agy:** 15 and 12 messages without a pause, no send-back, each shown once, by the two agents that do as they are asked;
  the message that came during a failed call was read. An agent that ignores the requests beside its messages took a send-back a message, 11 for 11, as the
  design says it does.
- Corrected in the plan: the flow imports nothing under `src/`; the baseline of the simulated run is a break that keeps the new
  triggers; two integration checks that proved again what another case proves are gone.

## 2026-12-28: a second reader of the plan

- **A session taken up again could be left deaf for good.** The transcript keeps the receiver an earlier agy process started and never tells its end.
  The rule set that aside only until this process had asked once, so where the first request came to nothing, as after a failed call or Escape, the old
  receiver counted as running from then on. Today's board asks again there. The hooks now keep which receiver was the last started
  when the process first met the conversation, and the question "was it asked" is gone from the rule.
- **What the two readers found is one thing:** each hole sat where a request that was made stood for a fact about a receiver. Every such stand-in is now
  gone, and the simulated runs take in a process that ends and is taken up, which they left out.
- The held forms now hold `show`, what is inside a fact, waiting answers and types. A message answered with `board post` is
  followed by another call in the simulation, as in agy.

## 2026-12-28: a third reader of the plan

- **A send-back would have been followed at once by a second request.** The requests of a turn's end and those of a model call were remembered apart, which did no harm
  while only a turn's first call asked. With every call asking, the call a send-back leads to would carry the request twice, and an agent
  that ran both would have its second receiver end its first. A model call now looks at the latest request, whichever hook made it. Lost: skipping the
  call after a send-back, which handles that one call and leaves the two memories.
- The simulated agent starts a receiver for every request it is given, so a request too many shows as a receiver displaced.

## 2026-12-28: a fourth reader of the plan

- It drove the rule through random sequences beside today's board, over the repository's own record functions: posts, prompts, take-ups, Escape, lapsed leases, failed
  starts and a slow board. It found no regression, no request too many and no receiver displaced.
- Two texts that say when agy's agent is asked, the hook command's help and the harness guide, were in no task. They are now, with a search for any other.
- A receiver that fails to start twice in a row is not asked for a third time until the next prompt, as today. The design now says so.

## 2026-12-28: a fifth reader finds nothing meaningful, and planning ends

- It ran the existing several-conversations simulation over the planned rule, and every case passed.
- It asked whether a new conversation is asked twice in its first call. The logs of the real agy show it is asked at `SessionStart` and not again at
  the first model call.
- Two small limits it named are now worded in the design and the plan; neither differs from today's board.
- **What let the holes in:** the rule was measured with sessions that go well, and each hole was in one that goes wrong (a failed call, a process that ends, a request
  left undone). The simulated runs the plan asks for hold those.

## 2026-12-29: the plan is approved, and the work is split over two checkouts

- The owner approved the plan and the change it made to the design.
- Tasks 1, 2 and 3 build on each other and are built in one checkout, in order. Tasks 5 and 4 share only `dist/` with them and are built in another beside
  it. Each task lands here as its own diff, with `dist/` built again here, after two fresh readers have read it.

## 2026-12-29: Task 1 lands, a session needs a receiver where none is attached for it

- **What the readers found:** the code was right, and its cases held less than they said. No case failed when another session's member was judged by its
  receiver, and the simulated agy composed the answer of `ownPresence` itself, so it tested its own copy. The answer is now one pure function in
  `src/member-state.mjs` that the boards' records and the simulation both call. R1's case is there, not in the file the plan names.
- **pi:** where the next prompt's receiver has already handed over and ended when a turn-end receiver looks, that one now arms and hands the next message over,
  where it ended `not-needed`. A second wake can then wait in pi's follow-up queue. No harm was found, by reading; pi's flow runs in the full gate.
- Seen red before the code: R1 (both fields `undefined`), R2 (`[false, false]` for `[true, false]`), R4 (`not-needed` for `handed-over`).
- Broken by hand, and what failed:

  | Break | What failed |
  | --- | --- |
  | another session judged by the receiver, not by presence | "does not take over": the working session of another process, `true !== false` |
  | another session's same-process test dropped | "present for another session of its own harness process" |
  | attached read from the lease alone, the harness process ignored | the gone process in `member-state` and `member-record-operations`; both A25 runs of `agy-conversations` |
  | attached from any lease, lapsed or not | "lapsed between turns" |
  | ended always false, and false in a turn | "ended in a turn" |
  | a heartbeat's lease not counted | the heartbeat row of `member-state` |
  | own session always, and never, in need | the turn-end cases of `receiver`, R2, R4, A8 |

## 2026-12-29: what Task 2's readers found, and a gap that stays

- One failed look at agy's process repeated the brief and the request, and the next good look repeated them again; the board of before gave nothing. The run was told in two ways:
  the rule kept the known run, and the requests and the brief used the conversation's bare id.
- Which of the two kept requests a hook weighs and writes was decided in the hook, with a copy in the simulation, and no case held that a hook keeps what it saw when it asks for
  nothing. One pure function, `reachNow`, now decides all of it for both. **It departs from the plan,** which gave `reachDecision` the request to weigh. Lost: mending each place.
- **A board that takes 2.5 s or more for each operation:** no hook of a turn asks. The hook has 5 s, and now writes the turn's record before it reads the member's, where the board of
  before read first. The session is then out of reach after a turn, where before it was asked at the first call. A simple shape would remove most of it: the write already
  has the record it wrote and could answer with it, so no read would follow. That changes an operation both boards and every harness share, so it is recorded as debt for the owner to judge.

## 2026-12-29: a send-back whose call fails left an agent deaf

- **Found by a wider run of the simulation than the plan asks for,** one seed in 8000, with an agent that answers in plain text: a turn's end sends the agent back with the request, that one
  call fails, and the end of the failed turn asks nothing, since a request for the same cause stands as made. The design says one failed call is recovered from.
- **Closed here, not recorded:** a failed turn's end is held back only by a request that a failed turn's end made. A model that keeps failing is still sent back once.
  Lost: asking at every failed end, which would send a failing model back ten times, and accepting it.
- Every hole so far sat in what a remembered request stood for. So the hooks are to keep the requests by the trigger that made each, and a table to say which of them hold a trigger back,
  in place of one more memory beside the two.

## 2026-12-29: Task 2 lands, agy's agent is asked at any model call

- An agy process that cannot be read is given as `null`, where the plan says undefined: what the hooks keep is JSON, which drops undefined, and the brief would then repeat at every hook.
  Where the first look in a process fails, one repeat can still follow, as before.
- What the hooks keep in the older form is no longer read. The board has no upgrade path, and it costs one more request at the most.
- Seen red before the code: A1 (no such trigger), A6 (`{}` for the request), A7 (sent back), A10 (the other order), and the repeat after a failed look.
- Broken by hand, and what failed:

  | Break | What failed |
  | --- | --- |
  | `failed-turn-end` out of the `ended-untold` row | A1's row; A7, `{}` for the send-back; A8 |
  | a detached receiver read as ended | A2, `start` for `nothing` |
  | `before` left out | A3, A8 and A9, `start` for `nothing` |
  | the `runs` row asking everywhere | A4; the hook's A25 |
  | a later call that ignores the cause, or a prompt count compared for difference | A5, "prompts not higher" |
  | a later call counted as prompted | A6, a run recorded as started |
  | `inherited` left out | A11, `nothing` for `start` |
  | a turn's end that writes `stopTold` alone, or is weighed against `told` | A12, a second request, and `{}` for the send-back |
  | an unreadable process taken for another run | A13, `none` for `runs` |
  | what was seen kept only where something is told | A9 in the core and at both hooks, a request for nothing |

## 2026-12-29: Tasks 5 and 4 land, `--id`'s form and the version

- **The held forms saw too little.** A reader made eight changes to the answers at once and the case that is to say "look at the version" stayed green: only the fullest form of each answer
  was held, three values were held through another part than the one a board uses, and nothing ran a subcommand. Now each form marks which fields are not always there, the queued reasons are one list
  that also keys their wording and is printed, and `board-command` holds what `show`, `members` and `post` print.
- **The rule grew:** a field left out at times where it was always given raises the version, and so does a subcommand, an option or a refusal's code that is renamed or taken away. A program that runs the
  one or acts on the other would be wrong as surely as one that reads a field.
- **What stays outside:** a change of form inside a board's own port. The comment at `ANSWER_VERSION` says so. Lost: a port written for the held forms, a stand-in for a part of the board.
- Seen red before the code: I1 (no example in the help), V1, V3, V5, V6 (`board printed a value with no version`), K1 (`does not take version`), K2.
- Broken by hand, and what failed:

  | Break | What failed |
  | --- | --- |
  | `U` allowed in a ULID | I2, no refusal of `…FAU` |
  | a door's answer, and its contract, versioned | V2 |
  | `lastFrom` renamed, `unread` as text or left out at 0, `successor` renamed, a value added to each closed set, and a field renamed, dropped or retyped in each other answer | V4, each its own form |
  | an issued credential returned unchecked | K3, no refusal |
  | `keep` refusing a field it does not know | K4 and the onboarding flow |
  | a field renamed or dropped in the `run` of `show`, `members` and `post` | its `board-command` case |
  | the sentence on unknown fields and codes cut from the help | V3 |

## 2026-12-29: Task 3 lands, messages without a pause hold on the real agy

- **On agy 1.6.4,** twelve messages posted as each before is read are all read, no turn's end asks for a receiver, and the session goes on listening. On the board of before the
  twelfth was never read and the session was `deaf`.
- **The simulation and its readers found three more holes in the rule,** each again a fact that stood for another: a request made on a call that then failed; the member's record's receiver, which may be another
  conversation's; and a process that could not be read, taken for another process. The hooks now keep each request by the moment that made it, with a table of which hold a moment back;
  compare the conversation's own last receiver; and compare runs in one place. The last also ended a second request while a receiver was starting and another conversation served.
- **Measured side by side on the same seeds,** 3000 runs an agent, one and two conversations: no doubled request and no displaced receiver is left with no added fault. The board of before had many.
- **Two gaps stay, and both are the owner's to judge,** since the board of before did not have them: several conversations in one process, after a failed call
  and within a third of a second (made by hand in 288 scenes, seen in none of 9000 seeded runs), and a board that takes 2.5 s an operation. The first can be closed by taking each started receiver as a new
  cause; where every start fails, that gives eleven requests in two minutes and a turn of ten send-backs, against two and one.
- **S5's first form could not fail.** agy puts `Stop hook blocked termination: ` before what a turn's end asks, so no line began with the request. Found by breaking it on the real agy. It now looks anywhere in a line.
- **S2 threw away what it saw on the way:** a message not read in its minute went unnoticed where a later prompt mended the session. It is now one of the things wrong.
- Seen red before the code: S4 (`DONE`), S2 with the plain-text agent, S2 with two conversations for each agent (a call with two requests), S5 on the board of before.
- Broken by hand, and what failed:

  | Break | What failed |
  | --- | --- |
  | later calls not asked, a turn's end asked while its receiver's end is untold | S1 and S3, ten send-backs and no receiver |
  | `turn-end` out of the `none` row | S6, no receiver and no send-back |
  | `failed-turn-end` out of the `ended-untold` row | S2, sessions deaf |
  | a failed turn's end held back by nothing, or by any turn's end | A5, A8, A12; S2 with the plain-text agent |
  | a turn's end held back only by its own kind | A12, once its fixture no longer held an earlier turn's end |
  | runs not compared | A5 of A11, and S2 |
  | a turn's end that asks, on the real agy | S5, `20 !== 21` |

- One run of the real agy failed because the disk was full (`touch: … No space left on device`); its repeat passed.

## 2026-12-29: the slow board is mended here after all

- `CLAUDE.md` lets a gap stand only where the harness itself causes it. The board of 2.5 s an operation is the board's own doing, and a loss this work makes, so it is closed in this
  effort and not recorded. The write already has the record it wrote, so the hook needs no second trip.
- The other gap, a conversation whose receiver another's replaces unseen, is written into `TECH_DEBT.md` and `KNOWN_LIMITATIONS.md` and put to the owner, as every way found to close it asks a failing agent
  without end.

## 2026-12-29: two fresh readers of the whole branch

- Neither found wrong behaviour. One ran 7200 seeded runs of its own, the release probe on both boards, and every command on both commits.
- **What they found that mattered:** the board now reads the `error` of agy's `Stop`, and no case would have noticed agy renaming it, as the unit cases write the event by hand. A flow case on the real
  agy is to hold it. The plan had listed the hooks' inputs and not asked which of them agy could change unseen.
- `board keep` no longer let an operator see that `board issue` had refused; it is to pass the reason on.

## 2026-12-29: the slow board and agy's `Stop.error` are closed

- **A hook of an agy turn decides from the record its own turn event left,** which the write already resolves to, so it needs one operation of the board. On a virtual clock it asks at every pace
  from 1 to 4.9 s an operation, where the board of before asked at the first call and at a turn's end only up to 2.4 s, and not at a later call. Not done: letting the write answer
  with presence, which would have every harness's turn event check its harness process for an answer only agy's hooks use.
- **S7, on the real agy 1.6.5:** a message handed over during a model call that then fails is read with nothing typed. With the hooks reading another field than `error`, the message was never read
  and the member was `deaf`.
- The criteria named A1 to A13 above are `REACH1` to `REACH13` in the plan and in the tests, as earlier efforts use the same A numbers in the same files.
- A receiver that ends without arming is asked for once more with nothing typed only where the first request was made at a session's start or a model call. `HARNESSES.md` and `TECH_DEBT.md` said it never was.
- Broken by hand: the written record left out at a turn's end (REACH10, `{}` for the send-back); the read left out where the write was refused (no decision); the given record ignored (the port suite,
  `[false, false]` for `[true, true]`).

## 2026-12-29: nothing slow stands between a hook's write and its decision

- **Deciding from the written record had a price the reader of the fix found.** `stop` started the filing of the turn between the write and the decision, so a receiver that ended meanwhile went unseen. At the end of a
  failed turn agy holds what that receiver handed over until its user types. The moment grew from about 10 ms to 134 to 290 ms.
- Each hook now names what runs before its turn event is written, what decides, and what runs after, and `stop` starts the filing before. Side by side on one loaded machine the moment went from 471 to 851 ms
  to 20 to 117 ms. The hook's five seconds for the board are counted once the filing has started.
- Seen red before the code: a receiver whose end is recorded while the filing starts, with `error` set, `{}` for the send-back. A first form of the case for the deadline stayed green under its break, and was written again.
- The whole agy flow passed on the real agy 1.6.5 with it.

## 2026-12-29: closed

**What shipped,** from `b2d19c4`: an agy session stays in reach however many messages come without a pause; every value `board` prints begins with its version, which `board keep` reads; and
`board post --help` says what form `--id` takes.

**What went wrong getting there.**

- **The rule for asking agy's agent was rebuilt several times,** in the plan and again in the code. Each hole was a remembered thing that stood for a fact it was not. The plan's own simulation held one kind of
  agent and one conversation, and looked only at how a run ended; the holes came out once it drew three kinds of agent, two conversations, and counted a wait that failed on the way.
- **Mending the slow board opened another gap,** at a failed turn's end, since what ran between a hook's write and its decision had not mattered while the hook read again. The reader of the fix found it by
  measuring, where the tests were green. A fix made after the last review needs a reader as much as the work did.
- **Three checks could not fail as first written:** S5's on the real agy, the case for a turn's end held back by its own kind, and the case for a filing slow to start. Each was found by breaking the code.
- **The plan did not ask which of agy's fields the change came to depend on,** so nothing held `Stop.error` until a reader of the whole branch asked.
- The machine's disk filled once, which failed one run of the real agy. Its repeat passed.

**How closing went.** Two readers for each task and two of the whole branch, one of whom read each later fix. No review of the notes that steer agents here has been made; it is offered to the owner.

**What is recorded for later.**

- For the owner to accept, in `KNOWN_LIMITATIONS.md` and `TECH_DEBT.md`: with several agy conversations open, one can stop hearing the board until its user types.
- In `TODOS.md`: two model calls of agy's that fail in a row, and a turn's end that waits without a bound for the process that files the turn.
- In the comment at `ANSWER_VERSION`: what a board's own port changes in an answer is not seen by a test that names the version.
