# Ready for the next release: design

**Journal:** [`journal.md`](../efforts/2026-12-28-release-readiness/journal.md), which holds the measurements this design
rests on and the reasons for its choices.

## 1. What this is for

Three things stand between the board and its next release.

- **An agy session stays in reach however many messages reach it without a pause.** Today it stops listening after ten,
  until its user types.
- **A program can tell whether it understands an answer of the board.** A hub being built elsewhere will read `threads`,
  `thread`, `show` and `members`, and write with `post`, `read`, `finish`, `reopen` and `heartbeat`. Today it can only
  compare field names.
- **`board post --help` says what form `--id` takes,** so a program can post under an id of its own.

**Non-goals.** Everything else in the queue, the neighbouring entry about a model call that fails as a message arrives
included. Stating all that a release line keeps, which the roadmap gives to the hub's own effort. A version in what the
harness doors and `board-recorder` print: a door answers in its harness's form, and a view names its own.

**Anti-goals.** A session made reachable by asking an agent for work it does not need. A version that changes so often, or so
rarely, that a reader learns nothing from it.

## 2. agy: asking for the next receiver costs no send-back

### What happens today

An agy receiver ends to hand a message over, so each message needs a new receiver, which only the agent can start. The board
asks in two places: at the first model call of a turn, and at a turn's end, by sending the agent back. agy allows ten
send-backs in one turn. A message that arrives during a turn joins that turn, so where messages keep coming the turn never
ends, each message costs one send-back, and after the tenth agy ends the turn with no receiver.

### Approaches

1. **Chosen: ask at the model call that shows the message, and send back only where nothing else will ask.** The hook before each
   model call can speak to the agent without spending anything. Measured on the real agy: no send-back in any run whose
   agent did as asked.
2. **Put the request in the text of the wake.** It costs nothing either. Rejected: a receiver cannot see whether its conversation
   needs another, one that ends without a message prints nothing, and the agent is told to take that text as a teammate's
   words, not the board's.
3. **A receiver that hands over without ending.** agy shows its agent a background command's output as the command ends, and
   offers no other way in, so there is nothing to build it on.

### The rule

Three facts decide whether the agent is asked to start a receiver. Each is read, none is inferred from another.

- **Is a receiver attached** for this conversation? That is not the same as the member being present, since a member in a turn is
  present with no receiver.
- **Is one on its way?** The agent has been told to start one and has started it, and it has not attached yet.
- **Is an end still to be shown?** A receiver of this conversation has ended, and agy has not told the agent yet.

| | A receiver is attached | One is on its way | An end is still to be shown | None of these |
| --- | --- | --- | --- | --- |
| **Before a model call** | nothing | nothing | asks | asks |
| **At a turn's end** | nothing | nothing | nothing: agy begins a turn to show it, and its first call asks | sends back |
| **At the end of a turn that failed** | nothing | sends back | sends back: after a failed turn agy holds the notice until its user types | sends back |

- **It asks once for one cause,** as today: again only where a receiver has attached since, the conversation was prompted since,
  or the agy process is another. An agent that answers the message alone is asked at its next call, as the answered
  message counts as a prompt.
- **A conversation that is not to serve the member keeps today's rule:** its receiver stands by, and it is not asked for a second.
- **What the agent is told fits the moment.** At a turn's end: start the receiver, then end your turn. Before a model call: start it,
  then go on with what you were doing, since the turn may hold work that a request to end it would cut short. The member's
  brief says the same.
- **Only a turn's first call says that the conversation was prompted,** as today.

Since the need is judged by the receiver and not by presence, the hook need no longer read the member's record before it
records the turn's start. That order was a special case, and it goes.

### Where the rule lives

- **Whether a session needs a receiver of its own** is one shared rule, used by every harness that starts a receiver at a turn's
  end. It changes there: for its own session it asks whether a receiver is attached; for another session it goes on asking
  whether the member is present, so it takes nothing from a session of another process that is in a turn.
- **What the member's record says** gains whether a receiver is attached, beside whether the member is present.
- **When agy's agent is asked** is agy's own pure decision, given the three facts and the moment.
- **agy's hooks** carry facts in and the request out, and decide nothing.

### What remains

An agent that ignores the request beside each message and heeds only a turn's end still spends a send-back a message. It has
then left two requests unanswered for each of ten messages in one turn. No asking reaches an agent that does not do what it is asked, on any harness
whose agent starts its receiver. The board promises what an agent that does as it is asked gets.

### What the change reaches

- **A working agy agent hears of more than one message in a turn.** Today only the first arrives while it works, and the rest wait for
  the turn's end. From now on each arrives as it comes, no more often than the board's wake interval. The turn it joins
  already holds several messages today where they come without a pause, so filing its reply meets nothing new.
- **Claude Code and Codex** share the rule of a session's own receiver. At a turn's end recorded as usual, both forms of it give the same answer.
  They differ where that record failed: the session is then still shown in a turn, and a receiver now starts where none did.
- **pi** starts its receivers in its extension; whether the shared rule meets it is checked, not assumed.
- **Several conversations in one agy process:** which one serves is decided as before.
- **The board stores nothing new,** so its stored form keeps its name.

## 3. A version in the board's answers

### Approaches: the owner's choice

1. **Recommended: every answer carries it.** `{ "version": 1, "threads": [ … ] }`. A reader checks the answer it holds, so an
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
- **It rises when a reader written for the number before could be wrong:** a field is taken away, renamed, given another type or another
  meaning, or a field with a closed set of values, such as a member's state, gets a new value.
- **It stays when something is only added:** a field, a subcommand, an option, a refusal's code. So a reader ignores a field it does not
  know, and takes a refusal's code it does not know as a refusal.
- **A reader compares for equality.** A number it was not written for, or none, is an answer it does not understand.

### Where it lives

- **One place adds it,** the core that answers an invocation of `board`, to whatever the subcommand gave. No subcommand names it, so a new one
  has it from the start.
- **The contract says it,** in `board --help` in full, and in each subcommand's contract in a sentence added in that one place.
- **A test holds what the number stands for:** the form of each answer the hub reads or writes by, written by hand beside the
  number. A change to one fails there, and the failure says when to raise the number. The answers of the other subcommands are not
  held this way, and the contract does not hide it from whoever changes them: the rule stands beside the number.

### What it reaches

- **`board keep` reads what `board issue` prints,** and takes nothing but the fields it knows. It takes the version too, and what was
  issued without one.
- **Programs and tests that compare an answer whole** see one more field.
- **`board facts` for a message the board does not hold** gives `{ }` today, and then gives the version alone.

## 4. The form of `--id`

`board post --help` says that `--id` is a ULID in capitals: 26 characters, the digits and the letters `A` to `Z` without `I`,
`L`, `O` and `U`, the first no higher than `7`, with an example; and that without it the board makes one. The example in the help
is one the board takes, which a test shows by reading it out of the help.

## 5. How it is shown to work

- **agy's decision:** a unit case for each cell of the table, and for each reason to ask again.
- **A simulated agy process,** which the tests have, gains what this effort measured: a message that joins a running turn, ten send-backs
  in one turn, and a notice held after a failed turn. Over long runs of random messages, prompts and failures, an agent that does as asked is never left without a
  receiver, and spends no send-back on messages alone.
- **The real agy:** in the full gate, messages posted each as the last is read are all read, with no request made by a turn's
  end and nothing typed. It fails on today's board.
- **The version:** a unit case for an answer, a refusal, a contract and a printed line, and the held forms. `issue` into `keep` is
  shown through the real commands.

## 6. Left to the builder

The names of the new facts and modules; how "on its way" is told from "an end still to be shown", for which what stood when the agent
was last told, together with the transcript, was enough in the measurements; the wording of each request.
