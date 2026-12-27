# agy-double-handover: journal

Goal: find why the full gate's real agy flow handed one message twice in a single run, and fix the cause.

## 2026-12-27: the board hands over once; agy shows it twice

**What the failing run says.** Both copies stand in one text of one request, `contents.84.parts.0.functionResponse.response.output`,
and both name one command, `task-180`: once after `Log output:` and once after `finished with result: Duration: 500ms`. One
receiver process, one wake.

**Reproduced on agy 1.6.4,** with the scripted model, from a scratch copy of the repository.

- A plain command that prints once: printed and ended on the same side of the call's 500 ms wait, shown once. Printed at
  200 to 460 ms and ended after 500 ms, shown twice, each time.
- The board's own receiver, unaltered, with a message waiting as it starts: it prints 317 to 515 ms after the model's
  call and ends within about 1 ms. The one that printed at 515 ms and ended at 516 ms was shown twice.

So a message that waits as the receiver starts is printed about when agy looks, and the load of the machine decides on
which side. This explains the earlier single case under heavy load too, which `TECH_DEBT.md` held as not established.

**A probe that misled.** The first delay put into the receiver was a statement above its bundle's imports, which run
first, so the receiver printed at once and then stayed alive for the delay. It showed doubling from 470 to 850 ms, as
though agy looked late. Moving the delay into the first import, and logging when it printed, gave the true picture.

## 2026-12-27: the fix

- **Chosen: the receiver wakes nobody before its row's `earliestWake`,** 1000 ms for agy, twice the wait, and the agent is told
  to give the least wait. The rule is one more bound on when a wake may be made, in the receiver's walk, beside the
  interval; the number is the row's. The cost: a message waiting as an agy receiver starts is read up to a second later.
- Rejected: ending the process sooner after it prints. It narrows the moment and cannot close it.
- Rejected: counting two showings in one response as one hand-over in the test. The model does see the message twice, and
  loosening the assertion was not ours to choose.
- Left: an agent that gives a longer wait than it was told. Recorded in `TECH_DEBT.md`.

**Other harnesses.** Claude Code and pi take the text from the ended process, and Codex is handed it by a command, so none
shows what a receiver printed before it ends. Their rows wake at once.

## 2026-12-27: what the fix uncovered

With the hold in place, probes of several messages in a row stopped after two or three, the session with no receiver. A
receiver that ends as its turn ends has its message reach the agent beside the board's request to start the next
receiver. The scripted model answers the message, and the board did not ask again, since no receiver had been armed and no
prompt typed since. The race was there before; the hold moved wakes to about when a turn ends and made it common.

- **Chosen: a board message the model has answered after counts as a prompt,** as a typed one does, so the turn's end asks
  again, once for that message. A message no answer follows does not count, as it is still on its way.
- Rejected: asking nothing while a wake is on its way. A receiver killed between its commit and its print would then
  leave the session without one, where today it is asked for.

After it: 33 messages over three real agy sessions, each shown once, the receiver's start delayed by 0 to 660 ms.

**Reviewed for what it reaches,** by a reader with no part in it. No loop without bound: each further asking needs a new message.
It asked whether agy may write a message into its transcript before a response already on its way, which would count it
too soon. In the 18 messages of the real transcripts kept, the next response answered the message each time. It also
found that a model call failing on that one request leaves no receiver, as before this effort; that is in `TODOS.md`.

**Found and left:** one of those sessions stopped after its tenth send-back. agy allows ten before it is next idle, its own
limit. It was so before this effort. It is in `TODOS.md`, for the captain to weigh.

## 2026-12-27: how the tests were seen to fail

Red before the code: the hold and the agy row's value, the message counted as a prompt, and the second asking at a turn's
end. Broken after it, each caught: the interval dropped beside the hold, a wake allowed only late, the wait left out of the
instruction, the wait changed without the row, and every injected step counted as a prompt.

## 2026-12-27: the full gate failed as agy crashed

The gate's agy flow failed in its first case on `c2318a6`: `Pane is dead (signal bus`, about a second after the turn's end. The board
recorded the end and told the sender. macOS's crash report has agy fail to page in a 32-kilobyte file it maps to write, the size of
the shared-memory file SQLite keeps beside a database. At a turn's end the board opened agy's `conversation_summaries.db`,
read-only, every 100 ms until agy said it was idle.

**Measured,** agy started and quit again and again, each crash matched to its run by process id:

- the database opened by another process meanwhile, mostly in a tight loop: 6 crashes in 146 sessions;
- a copy of its files read in place of it, or nobody reading: none in 115.

A first batch gave 24 more, all in two of its three runs, whose process ids were not kept, so it is not counted. The rate
varies much between batches, and which step inside SQLite does it is not established. The link is likely, not proven, and
that the gate's crash was this one is inferred from the same failing address in agy's code and the moment it came.

- **Chosen: copy the log and then the database, and open the copy.** Nothing of the board's then takes part in agy's shared
  memory. A row agy moves between the two copies is in both. A copy that cannot be read is no answer, and the next look asks again.
- Rejected: opening it as immutable. That takes no part in the shared memory, but reads past the log, where agy's newest rows are.

The test was red before the change, on a data folder that may be read and not written.

## 2026-12-27: the remaining gap is accepted

The captain accepted that an agy agent giving its receiver a longer wait than it was told can be shown a message twice.
Nothing is lost by it, and agy does not tell a command the wait it was given. `KNOWN_LIMITATIONS.md` tells the board's users.

## 2026-12-27: closing

**Shipped:** a receiver's earliest wake; the second asking at a turn's end; agy's list read from a copy.
**Went wrong:** a probe's delay ran at the wrong moment and drew the window too wide; the first fix made a rare race common; the
first gate failed on agy's crash.
**Recorded for later:** in `TODOS.md`, the ten send-backs agy allows, and a model call failing as a message arrives; in
`TECH_DEBT.md` and `KNOWN_LIMITATIONS.md`, an agent that gives its receiver a longer wait than it was told.
