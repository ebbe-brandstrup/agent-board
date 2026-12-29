# Ready for the next release: design

**Journal:** [`journal.md`](../../efforts/2026-12-28-release-readiness/journal.md), which holds the measurements this design
rests on and the reasons for its choices.

## 1. What this is for

Three things stand between the board and its next release.

- **An agy session stays in reach however many messages reach it without a pause.** Today it stops listening after ten,
  until its user types.
- **A program can tell whether it understands an answer of the board.** A hub being built elsewhere will read `threads`,
  `thread`, `show` and `members`, and write with `post`, `read`, `finish`, `reopen` and `heartbeat`. Today it can only
  compare field names.
- **`board post --help` says what form `--id` takes,** so a program can post under an id of its own.

**Non-goals.** Everything else in the queue. The neighbouring entry, about a model call that fails as a message arrives, is
narrowed by this work and not closed: one failure is recovered from, and a second in a row is not. Stating all that a release line keeps, which the roadmap gives to the hub's own effort. A version in what the
harness doors and `board-recorder` print: a door answers in its harness's form, and a view names its own.

**Anti-goals.** A session made reachable by asking an agent for work it does not need. A version that changes so often, or so
rarely, that a reader learns nothing from it.

## 2. agy: asking for the next receiver costs no send-back

### What happens today

An agy receiver ends to hand a message over, so each message needs a new receiver, which only the agent can start. The board
asks as a session starts, at the first model call of a turn, and at a turn's end, by sending the agent back. agy allows ten
send-backs in one turn. A message that arrives during a turn joins that turn, so where messages keep coming the turn never
ends, each message costs one send-back, and after the tenth agy ends the turn with no receiver.

### Approaches

1. **Chosen: ask at the model call that shows the message, and send back only where nothing else will ask.** The hook before each
   model call can speak to the agent without spending anything. Measured on the real agy: no send-back in any run whose
   agent did as asked.
2. **Put the request in the text of the wake.** It costs nothing either. Rejected: a receiver cannot see whether its conversation
   needs another, and one that ends without a message wakes nobody with a request.
3. **A receiver that hands over without ending.** agy shows its agent a background command's output as the command ends, and
   offers no other way in, so there is nothing to build it on.

### The rule

A receiver that is attached needs no successor. Where none is attached for the conversation, two things the hook can read say
what its agent's last receiver is doing:

- **agy's transcript** says whether the receiver the agent started last still runs, as far as agy has told the agent.
- **The member's record** says whether the receiver that attached last has ended. An end is recorded as such, so a receiver that is
  only late to renew its lease is not taken for one that ended.

The first names the receiver the agent *started* last, the second the one that *attached* last, and those differ while a new one is about to
attach. So the hooks keep, in the conversation's own folder, which receiver of the conversation they saw attached while an earlier one was the last started. The
record's receiver is the one the agent started last where it is not that one.

The transcript also outlives an agy process, and agy never tells the end of a command an earlier process ran. So the hooks keep which receiver was the last
started when this process first met the conversation. That one is not running, whatever the transcript says, and counts as none. What the agent was
asked, and when, plays no part in any of this.

| No receiver is attached, and the last one | As a session starts, or before a model call | At a turn's end | At the end of a turn that failed |
| --- | --- | --- | --- |
| **runs**, as far as anything says: it is about to attach, stands by, or is late to renew | nothing | nothing | nothing |
| **has ended, and agy has yet to tell the agent** | asks | nothing: agy begins a turn to tell it, and that turn's first call asks | sends back, as agy holds the notice until its user types |
| **has ended, and the agent was told**, or there was none | asks | sends back | sends back |

- **It asks once for one cause,** as today: again only where a receiver of this conversation has attached since, the conversation was prompted since,
  or the agy process is another. An agent that answers the message alone is asked at its next call, as the answered
  message counts as a prompt.
- **What holds a request back depends on where it would be made.** A model call asks nothing where any hook has asked for the same cause, so the call a send-back leads
  to carries that request alone. A turn's end asks nothing where any turn's end has, failed or not, so an agent that left a call's request undone is still sent back, once. The
  end of a turn that failed asks nothing only where such an end has, since the call that carried any other request may be the one that failed.
- **A conversation that does not serve the member needs no rule of its own.** The record is then about another conversation and says nothing
  of this one's receiver, which so counts as running until agy says otherwise. That is today's behaviour, and today's special case for it goes.
- **A receiver that ends before it attaches** leaves no end on the record, so it counts as running until agy has told the agent. The
  next call, or the turn's end, then asks, unless that receiver was itself the one last asked for there: a start that always fails is not asked for
  over and over, and the next prompt asks again. After a turn that failed nothing does until the user types: that takes a failed model call and a
  failed start together.
- **What the agent is told fits the moment.** At a turn's end: start the receiver, then end your turn. Before a model call: start it,
  then go on with what you were doing, since the turn may hold work that a request to end it would cut short. The member's
  brief says the same.
- **Only a turn's first call says that the conversation was prompted,** as today.

Since the need is judged by the receiver and not by presence, the hook need no longer read the member's record before it
records the turn's start. That order was a special case too, and it goes.

### Why ten cannot be reached by messages alone

A message can land while the hook before a model call is already running. The agent is then shown it with no request beside it. Its next call asks; and where it
answers in plain text and ends its turn, the turn's end sends it back, once. agy counts the send-backs of one turn, and a turn's end that finds a
receiver running, or an end still to be told, lets the turn end and so starts the count again. Ten in one turn would take ten turn's ends in a row that
each found a message landed in that moment, a fraction of a second, and answered in plain text.

### Where the rule lives

- **Whether a session needs a receiver of its own** is one shared rule. It changes there: for its own session it asks whether a
  receiver is attached; for another session it goes on asking whether the member is present, so it takes nothing from a session of
  another process that is in a turn.
- **What a member's record answers** gains whether a receiver is attached and whether it has ended, beside whether the member is present. Both are on
  the record already.
- **When agy's agent is asked** is agy's own pure decision, the table above.
- **agy's hooks** carry facts in and the request out, and decide nothing.

### What remains

An agent that ignores the request beside each message and heeds only a turn's end still spends a send-back a message. It has
then left two requests unanswered for each of ten messages in one turn. No asking reaches an agent that does not do what it is asked, on any harness
whose agent starts its receiver. The board promises what an agent that does as it is asked gets.

A receiver that dies alone and records no end, as one killed by itself, counts as attached until its lease lapses. Where its session's turn is over by
then, nobody asks for another until the next prompt, as today.

With several conversations at work in one agy process, one can be left without a receiver where its model call failed and another conversation's receiver took the record
in the moment before a hook of its own looked, and its new receiver then ended with no message. The other conversation's receiver serves the member meanwhile. Where that conversation is
closed, a message waits for the next prompt. The board of before asks again there. It takes a failed call, another turn within a third of a second, and a receiver that hands nothing over.

A hook gives up on a board that takes five seconds or more for one operation, so nobody is asked on such a board. A hook of a turn needs one operation to ask, as it decides from the
record its own turn event left. The first call of a turn a prompt began makes a second, to record that the conversation was prompted. Where each takes 2.5 seconds or more, that one is given
up on and may not land, as today: another conversation of the same agy process then goes on serving the member until the next prompt.

### What the change reaches

- **A working agy agent hears of more than one message in a turn.** Today only the first arrives while it works, and the rest wait for
  the turn's end. From now on each arrives as it comes, no more often than the board's wake interval. The turn it joins
  already holds several messages today where they come without a pause, so filing its reply meets nothing new.
- **pi** shares the rule of a session's own receiver, as it starts one at each turn's end. The answer differs where its session is
  in a turn with nothing attached: the end was not recorded, or the next turn has begun already. A receiver then attaches where it
  ended as not needed. In the second case the prompt starts one as well, and the later takes the place of the earlier, as today
  where two start. A unit case holds the rule, and pi's flow in the full gate meets it.
- **Claude Code and Codex** start no receiver at a turn's end and never meet the rule.
- **Several conversations in one agy process:** which one serves is decided as before.
- **The board stores nothing new,** so its stored form keeps its name.

## 3. A version in the board's answers

### Approaches

1. **Chosen by the owner: every answer carries it.** `{ "version": 1, "threads": [ … ] }`. A reader checks the answer it holds, so an
   upgrade between two calls cannot mislead it, and it needs no extra call. Cost: one small field in each answer, agents'
   included.
2. **A command of its own,** `board version`, giving `{ "answers": 1 }`. Answers stay as they are. A reader must ask again to
   notice an upgrade, and one that never asks learns nothing.
3. **The caller names the version it understands,** `board threads --answers 1 …`, and is refused where the board gives another. A reader
   cannot misread. It adds an option to every subcommand, and promises that several versions could be served, which nobody
   has asked for.

The rest of this section describes the first.

### What it is

- **One whole number for all that `board` prints:** each answer, each refusal, each contract, and each line of a command that prints
  several. It starts at 1. It is not the package's version, which changes at every release.
- **It rises when a reader written for the number before could be wrong:** a field is taken away, renamed, left out at times where it was always
  given, or given another type or meaning; a field with a closed set of values, such as a member's state, gets a new value; or a subcommand, an option or a
  refusal's code is renamed or taken away.
- **It stays when something is only added:** a field, a subcommand, an option, a refusal's code. So a reader ignores a field it does not
  know, and takes a refusal's code it does not know as a refusal.
- **A reader compares for equality.** A number it was not written for, or none, is an answer it does not understand.

### Where it lives

- **One place adds it,** the core that answers an invocation of `board`, to whatever the subcommand gave. No subcommand names it, so a new one
  has it from the start.
- **The contract says it,** in `board --help` in full, and in each subcommand's contract in a sentence added in that one place.
- **A test holds what the number stands for:** the fields of each answer the hub reads or writes by, and the values of each closed
  set in them, written by hand beside the number. The answers it compares are made by the cores that make them for a board, never by a
  board written for the test, so a field renamed in the source fails there, and the failure says when to raise the number. The answers
  of the other subcommands are not held this way; the rule stands beside the number for whoever changes one.

### What it reaches

- **`board keep` reads what `board issue` prints,** so it is a reader like any other and keeps the same rules: it ignores a field it does not
  know, and refuses a number that is not its own, or none, saying to issue the credential again. Today it refuses any field it does not know.
  A credential kept from a release before this one is therefore issued again, which this release asks for anyway, as what a credential
  must permit has changed since.
- **Programs and tests that compare an answer whole** see one more field.
- **`board facts` for a message the board does not hold** gives `{ }` today, and then gives the version alone.

## 4. The form of `--id`

`board post --help` says that `--id` is a ULID in capitals: 26 characters, the digits and the letters `A` to `Z` without `I`,
`L`, `O` and `U`, the first no higher than `7`, with an example; and that without it the board makes one. The example in the help
is one the board takes, which a test shows by reading it out of the help.

## 5. How it is shown to work

- **agy's decision:** a unit case for each cell of the table, for a receiver that ends before it attaches, for a conversation that does not serve, and for each reason to ask again.
- **A simulated agy process,** which the tests have, gains what this effort measured: a message that joins a running turn, ten send-backs
  in one turn, and a notice held after a failed turn. Over long runs of messages, prompts, single failed calls and agy ended and taken up again, each made from a seed the case names, an agent that does as asked
  is never left idle without a receiver, and never sent back ten times in one turn.
- **The real agy:** in the full gate, messages posted each as the last is read are all read, with no request made by a turn's
  end and nothing typed. It fails on today's board.
- **The version:** a unit case for an answer, a refusal, a contract and a printed line, and the held forms. `issue` into `keep` is
  shown through the real commands.

## 6. Left to the builder

The names of the new facts and modules, and the wording of each request.
