# robust-gate: journal

Goal: a failing full gate means a fault. Every case that can fail for timing, ordering, load or a shared resource is
found, and the cause such cases share is removed.

## 2026-12-28: the case of the Codex hook ended at its timeout

**Cause, a fault of the test.** The stand-in Codex ended the hook 2 s after it started it. The case then took for granted
that the receiver had made its first write by then. On a loaded machine the hook died first, so there was no record to
close to writes.

**Reproduced:** a timeout of 0.15 s gives the gate's own `ENOENT … chmod …/critic/.state/member`; from 0.25 s up it passes
on a machine at a load of 8 on 16 cores. 96 busy processes for a few seconds did not bring it out at 2 s.

**The failure hid a second one.** The `chmod` in the message is the cleanup's, not the case's. The cleanup threw at its first
step, so the receiver was never resumed: one stopped at 22:40 on 2026-12-27, in the gate that failed, was still there the next
morning.

- **Chosen: the case says when the timeout comes,** once it has seen the receiver stopped in its write. The stand-in holds
  no clock. Its `end()` ends the hook, itself and every receiver that watched it.
- Rejected: a longer timeout. It moves the load at which the case fails and makes every run slower.
- Seen: with the hook started 4 s late the case passes; with the record left open to writes it fails, as nothing is queued.

## 2026-12-28: how the suite is read

Six independent readers, a slice each, told to establish each finding by holding one step back until the case fails:
started forwarders; the local store and views; NATS doors; harness and command doors; flows and harness runs; the board port
suites with the fixtures everything rests on.

## 2026-12-28: what the readings share

Four of six readings are in: started forwarders, NATS doors, harness and command doors, the port suites. Nearly every
finding was made to happen by holding one step back. They share four causes.

- **A real time limit runs while the case still has to reach its step.** By far the widest: short forwarder leases, a
  command's `--timeout`, and limits of the NATS client library's own that nobody wrote down.
- **One process's progress is taken as proof of another's,** or a state that passes is waited for.
- **Cleanup that a failing case does not reach,** which leaves processes behind and hides the first failure.
- **A fixture does by hand, less well, what the board already does:** a grants table written in place, a port let go and
  taken again.

**Chosen: the case brings the moment about by an event;** a length no assertion rests on lies beyond the watchdog, and a rule
that a core holds is a unit case on a virtual clock.
Rejected: longer limits, which only move the load at which a case fails.

**Faults of the board found on the way:**

- A forwarder connecting to a NATS server that accepts and never answers took two minutes to end after SIGTERM. Being fixed.
- After a NATS server restarts, a message answered as delivered is missing from `inbox --unread` for 45 to 136 ms, in 8
  restarts of 9. Being fixed.
- A grants table read while it is written in place refuses a post for good, once in 150 posts with the table rewritten every
  10 ms. The board's rule is that a broken table grants nothing, so changing it is the captain's choice.
- `board-receive --timeout T` can take about 2T where its forwarder is slow. Which reading its contract supports is being looked at.

**A reader went wrong:** one early stub claimed that signalled process ids had been reused. The reader withdrew it.

## 2026-12-28: the last two readings, and three more faults of the board

- **After `/new` in agy, the old and the new conversation take the receiver from each other without end.** Seen with nothing
  injected: 44 to 69 model turns in 20 s of an idle session, four runs of four. The flow's case passed because its wait is long.
- **Removing the `views` folder can end a running forwarder,** though `KNOWN_LIMITATIONS.md` tells users to do nothing.
- **A post made just after a grants change can be refused for good,** as a pass reads the grants before it lists the requests.

A case that passes slowly had hidden the first. The readers' question "can it pass while proving nothing" found it, not a failure.

Seven lanes fix the findings, split by the files they own.

## 2026-12-28: what the lanes built, and the choices in it

- **NATS fixtures reach the server through one door** whose only bound is the watchdog, and the linter refuses a test that connects
  otherwise. The linter's existing refusals of imports carry it, so it is a row and not a new check.
- **A restarted server keeps its address:** the test's process holds the one the clients know, and each start listens on a port of its own.
- **A request is judged by grants read after it was listed,** on both boards. The same order could wrongly return a message or
  write its undeliverable fact; both are fixed with it.
- **A stop ends a connect being made.** The library cannot abort one, so the process leaves once its board is closed.
- **What is unread on NATS is told from the board where the server has not copied a post yet.** Each copy names the place it came
  from. A member's newest entry stays, so that place is known; the cost follows what is unread and the lag. A member with
  no entry at all costs a listing of its history, in `TECH_DEBT.md`.
- **In agy, a conversation becomes its process's newest as it starts or as a prompt is typed in it,** not in any turn. A turn begun
  by the end of its own receiver used to count, and that closed the loop.
- **A view that goes away under a write is a lost view,** and the views are published again. If something keeps removing them, the
  forwarder ends after eight tries in a row and says why. Rejected: trying without end, which leaves posts with no answer.

**A test's own teardown was a finding too:** Claude Code's flow passed each case and then failed as the board's folder was removed
under a `board-turn` that still wrote. The flows now wait for every program of the door.

## 2026-12-28: a review sends the agy fix back

The fix that ended the loop could leave the user's own conversation deaf. A conversation that starts or is typed in became the
newest, and the old one's receiver ended for good; but the newest may never serve, as with `/btw` and then Escape. The board
before the change answered the same post in under 3 s. The fix had handled the loop and not asked who serves when the newest cannot.

- **Ruled: redesign, with what must hold stated first:** one conversation is woken at a time, idle ones cause no turns of each
  other, and the member is reachable while any conversation of the process can serve it.
- The same review found that A22 and A23 had lost strength: they passed with the start hooks telling the agent nothing. They
  are to assert what the model is asked.

**Two more faults of the board, found while fixing tests:** a command that answered at its time limit runs on until the forwarder
start it gave up on is over (answered at 2.1 s, ended at 10.1 s), and `board-receive --timeout` can take twice the time given. The
history showed the second had been right once.

**Tried and dropped: a forwarder lease beyond the watchdog on every case board.** Five files of 45 failed, as a wait asks after
its forwarder each quarter of the lease. A case about a stopped or started forwarder asks for such a lease instead.

## 2026-12-28: the other two reviews

- **NATS and the forwarder's pass:** five findings, all fixed. A stopped run now has one request wait, 5 s, for all it lets go of: a
  server that answers costs a successor nothing, and a silent one cannot hold the stop longer. A forwarder refuses nothing for good
  by a grants table that is not JSON; the request waits until the table is repaired. That also closes the half-written table
  found by the readers, which was to be a question.
- **The local views:** a whole republication can still write its mark over views taken away between two commits, so a member
  can be told that nothing is unread. It was so before this effort, but the change had claimed to close it. Sent back, with building the
  views aside and putting them in place in one step as a candidate.
- One deleted case had guarded something nothing else does, the outbox's rewrite of a swept temporary. It gets a case again.

## 2026-12-28: started forwarders and commands that outlive their answer

- **The case boards' forwarder** has a lease that lapses when the case says so, so no case races a short one.
- **Board fault, fixed:** a command that had answered at its time limit stayed alive until work it had given up on ended, 8 s
  later in the case seen. Every command's process now ends once its output is written. A start cut off before it launched its forwarder
  launches none, and the next command that needs one starts it.
- **Board fault, fixed:** `board-receive --timeout` could take twice its time, as it was counted once for opening the board and
  again for the wait. It counts from the command's start.
- **Board fault, found and sent back to be fixed:** on NATS neither limit bounds a connect that the server never answers.
- After the merge 2224 unit cases pass, and 324 cases in the forty files that the merge touches or feeds.

## 2026-12-28: a NATS server that never answers a connect

- **Board fault, fixed:** a command's time limit, and a receiver's stop, now end the wait to reach the board the first time. A 1.5 s limit
  against a silent server took the whole connection lease (20.1 s with a 20 s lease) and takes 1.6 s. A board not reached is refused
  `no-board`, as "nothing for you" would claim that it was looked at.
- **Ruled, and sent back:** a listen always has at least one request wait, 5 s, to reach the board, whatever its limit. With a strict short
  limit a slow connect refuses a message that waits, which the command promises to hand over, and two flows would race a short limit again.
- **Ruled, and sent back:** past its stop or limit a receiver that had reached the board has one request wait to record its end, not the
  connection lease. A later end is not recorded, and the member's waiter lapses with its lease, as it does for a receiver that is killed.

## 2026-12-28: the last limits on NATS, and views made again whole

- **A listen has 5 s at least to reach the board,** and one in which no look was answered is refused `no-board` in place of "none". A
  receiver has one request wait past its stop or limit to record its end: 5.0 s where it took 19.4 s with a 20 s connection lease.
- **Local views, board fault fixed:** views published again are built under a private name, mark included, and take the name `views` in
  one rename, so none are marked whole while a part is missing. The reviewer's script that removed them live ended whole 40 times of 40,
  where 8 had ended with a part missing.
- **Left, in KNOWN_LIMITATIONS:** where another program removes a part of the views in place and no write fails, answers can be short until
  the forwarder's check repairs it. Publishing all views again costs 73 to 120 ms a commit, as before.
- **Two guards restored:** the outbox's rewrite of a swept temporary has its case again, and a real connection reset under a post, which the
  deleted submission file had held alone, has a real-system case in `nats-connection.integration.mjs`.

## 2026-12-28: review of the limits and the stops

Three findings, all sent back:

- **A short limit never starts a forwarder** on a local board, as the command ends before it has launched one. A message queued with no
  forwarder then never arrives, however often its recipient polls with `--timeout 0`. This came with "every command ends once it has answered".
- **A receiver's last 5 s run while nothing is asked of the server,** so a slow hand-over or a slow healthy server leaves its end unrecorded.
- **A listen answers "none"** on a NATS server that fell silent after its first look.

What they share: a bound meant for one wait was laid over the work beside it, or an answer said more than the last look showed.

## 2026-12-28: agy's conversations, and the review of the views

- **agy redesign merged.** Of one process's conversations, the one last prompted serves the member once its receiver runs; until then, or
  once it has left, another whose receiver runs serves, and the rest stand by without ending. A unit case walks every order of up to
  three of fifteen steps. The deaf cases that the review found are read and answered on real agy.
- **Waits that remain,** stated in the README: 30 s after a dismissed `/btw` or a deleted conversation, and about 10.5 min after Escape in a
  turn that a message began. A fresh review of the redesign is under way.
- **The views' swap holds,** also with a forwarder stopped part way and replaced. Three gaps beside it, all older than this effort, are
  sent back: `board thread` can deny a thread while the views are set aside, a receiver started during a rebuild ends instead of waiting,
  and a publication that fails on a full disk keeps the space it took.

## 2026-12-28: review of the tests

- **Two guards had been lost with deleted cases,** and are being restored: that the recorder keeps its position, records what it sent and
  refuses a member that may post, and that a NATS post gives up after the connection lease.
- **Two cases could still fail under load:** a receiver whose limit passes before it sets out for the board answers `timeout` where its help says
  `no-board`, a fault of the board, and one case of the port suite runs a 2 s limit while its port still connects.
- **Cleanup:** the stand-in Codex could leave receivers where its hook failed as it was ended. Every cleanup is read for the same fault.
- What the lost guards share: a case was judged held elsewhere by reading. From here each deletion is checked by a break.

## 2026-12-28: review of the agy redesign

The serving rule holds for the most part; six findings are sent back. The two that matter share one cause, that the board keeps only the
newest conversation's name and answers "has it left" on two clocks, one for the place and one for the messages:

- After `/btw` is dismissed, the next post can go to a conversation the user has left (2 of 6 dismissals on real agy).
- A message handed to a dismissed `/btw` waits a turn's lease, 10 minutes, while the member reads `listening`.

The others: a NATS outage ends the receivers standing by, each of which begins a turn on agy; each one standing by costs a process and
about 12 requests a second on NATS; and two limits and contracts are to be stated.

## 2026-12-28: the order of agy's conversations is stored, and agy says which have left

Two rulings on the agy findings:

- **The stored form changes.** The board keeps one process's conversations in the order last prompted, in place of the newest one's name, so
  `BOARD_FORM` is raised. The form it replaces is unreleased; a board made by a build of `main` since 25 December has to be started
  anew. Rejected: keeping the order in agy's own folders, which rests a board rule on private files, and having receivers infer it,
  where one missed change leaves two that each think they come later.
- **Whether a conversation has left is agy's word,** read from a copy of its list. The board's records alone cannot tell a long turn from an
  aborted one, which is why the first design needed four cases on two clocks.

## 2026-12-28: the reviews' findings on limits, stops and views are closed

- **A bound counts only the wait it is for.** A command's limit cuts the wait for a forwarder, never its launch, so a message queued with none
  running is delivered however short the recipient's polls are. Past a run's end the 5 s count only while the server leaves something
  unanswered, and start anew at each answer. The last look decides between "none" and `no-board`.
- **Nothing read from the views is given out unless their folder stayed in place through the read,** answer or refusal.
- **A receiver started while the views are made again arms at once and waits as an armed one does.** The wake record is tidied of read
  messages later, which is all that had needed the views at a start.
- **Left, not measured:** a receiver stopped while it counts a long backlog on a slow link finishes the count first.

## 2026-12-28: test guards restored, and every cleanup reached

- **The recorder's wiring and a NATS post's time to give up** have their cases again, each seen red.
- **Every cleanup of a case, a suite and a file runs whatever the one before it did.** `node:test` runs no `after` hook past one that fails,
  which was cause 3 of the six readings in its general form, so the test module that every case is declared through now sees to it.
- **The port suite's deadline case** runs on a clock that the case steps.
- After the merge 2274 unit cases pass. The 586 cases of the board's integration files had passed on the merge before it.

## 2026-12-28: every deleted case checked by a break

The reviewer broke the source behind each case that this branch had deleted or narrowed, 54 breaks in all. Four more behaviours had lost their
only guard, each a wiring whose rule a unit case holds: that a forwarder reads the grants anew before it calls a message undeliverable, that a
local read keeps to its command's deadline while a forwarder starts, that `provision` refuses text that is no credential, and that a long text
is read whole from standard input. They are being restored. The other behaviours went red, but for a few breaks that proved nothing.

## 2026-12-28: agy's conversations, second round

- **Built as ruled and merged.** The stored form is `8-prompted`. Whether a conversation has left is one rule that the place and the messages
  both read, in place of four cases on two clocks.
- **The waits now:** about 2 s after a dismissed `/btw` or a deletion, where it was 30 s and 10 minutes for its message; 30 to 40 s after Escape in a
  turn that a message began, where it was 10.5 minutes.
- **Added by the builder:** as the serving conversation leaves, a receiver first gives way to each conversation prompted after its own. Without
  it the wrong one served first after 5 of 6 dismissals on real agy; with it the right one served 12 times of 12.
- **Standing by costs less:** 0.15 CPU-seconds a minute for 0.8, and 3 requests a second on NATS for 12.
- **For the captain to accept,** in KNOWN_LIMITATIONS: after Escape the message goes to another conversation and the first may still show it at its
  next prompt; and each open conversation keeps a receiver process of 80 to 110 MB.
- Trial run of the full gate on `db1b0c5`: passed in 498 s, load average 14 to 34 on 16 cores.

## 2026-12-28: second review of agy, and a gate under load

- **All six findings are closed,** and the reviewer would keep the design: 15 of 15 dismissals on real agy went back to the right conversation.
- **One gap is sent back.** Where a message was handed to a conversation whose turn then hangs, and its user goes on in another, the sender is
  told nothing until the hang ends, as the forwarder judges reach by the serving conversation's run alone. With it goes the second rate of
  looking while standing by.
- **Trial run of the full gate** on `6539852` beside 48 busy processes: passed in 1043 s, load average 136 at its end on 16 cores.

## 2026-12-28: a hung conversation's sender is told, and three limits are written down

- **A message is judged by the run it was handed to,** whichever conversation serves. On real agy the sender is told 29.5 s after the hand-over, with
  the leases shortened, where nothing came in 74 s before.
- **A receiver standing by looks at the board every 2 s, always;** only the look at agy's list is slower.
- **Three limits are in the documents for the captain to accept:** agy drops a message handed over while it ends a failed turn; an `Interrupt` hook of
  Codex's slower than about 3 s leaves the member `working`; and the cases of the hook commands rest on the product's fixed 5 s.

## 2026-12-28: one simplification taken back

A fresh reader of the last two commits found the rule for undeliverable messages sound, and the other one faulty. Having every receiver that
stands by look every 2 s, while an answer from agy's list is held for 10 s, let one that heard first take the place before a later one had asked. After
Escape in a long turn a post could go to a conversation prompted earlier. I had asked for that change to be rid of a second rate, and the second
rate was what kept the two in step. It is reverted. The model of agy ran with a lease so short that the two rates were equal, so a case at the default
leases now holds it, seen red on the reverted commit.

## 2026-12-28: five counted runs, two failures, both the board's

Five full gates on `184797b`, two of them beside 48 busy processes: three passed and two failed. Neither failure was a test's own.

- **A forwarder on NATS said it forwards before anybody could list whom they may address.** A member that asked at once was refused
  `not-granted`. The local board readies itself before it says so; the NATS board had left that step empty. It now publishes the lists there, so
  the guarantee is the board's and no case waits for it. Reproduced by stopping the forwarder at the moment it says it forwards.
- **A listener made again while the server still removes the last one was refused.** `TECH_DEBT.md` held this, to be revisited if it made the gate
  unreliable. A wait now asks again where the server says that it failed, rather than that it refuses, and gives up with the server's own words after
  the connection lease. The answer was taken from a real server whose folder for listeners was closed to writes: status 500, code 10012. The
  views a listing makes are kept in memory, so they cannot meet it.
- Each new case was seen red on a deliberate break, six breaks in all.

## 2026-12-28: five of five, and the effort closes

**What shipped.** The full gate passed five times in a row on `406d3ee`, on 16 cores, each time with no failure; what a run leaves out is
named in it with its reason, such as a step a harness does not offer.

| run | busy processes beside it | one-minute load, start → end | wall time |
| --- | --- | --- | --- |
| 1 | 0 | 14.7 → 24.5 | 728.27 s |
| 2 | 48 | 24.5 → 130.7 | 821.72 s |
| 3 | 0 | 130.7 → 40.2 | 560.77 s |
| 4 | 48 | 40.2 → 151.6 | 676.76 s |
| 5 | 0 | 151.6 → 33.7 | 580.88 s |

The causes the findings shared are removed from the tests, and the faults of the board that they had shown are fixed.

**What went wrong getting there.** Several first repairs were wrong, and were found by readers who ran them. Six behaviours lost their only guard
as cases were deleted, and were found by breaking the code behind each. A simplification asked for late brought a fault in agy and was taken back.
The first count failed twice in five, on two faults of the board's that no reader had taken for one: one was already in `TECH_DEBT.md` as unlikely
to matter.

**What is recorded for later.** In `KNOWN_LIMITATIONS.md` and `TECH_DEBT.md`, for the captain to accept: agy after Escape may show a message in two
conversations; each open agy conversation keeps a receiver process of 80 to 110 MB; agy drops a message handed over while it ends a failed turn; an
`Interrupt` hook of Codex's slower than about 3 s leaves the member `working`; and the cases of the hook commands rest on the product's fixed 5 s.
The gate is far from its aim of 90 s, which this effort did not set out to change.

The captain accepted all five limits, and asked for one entry more in `TECH_DEBT.md`: the receiver implemented again in a language that takes less
memory.
