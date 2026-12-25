# The owner's conversations are threads on the board

**Journal:** [`.journals/2026-12-14-111317-owner-threads.md`](../../.journals/2026-12-14-111317-owner-threads.md), which
holds the measurements, the owner's rulings and the alternatives that lost.

## 1. The problem

The person who owns an installation talks with many agents across many efforts. What he types and what each agent
finally answers are buried in a session's tool calls, and a reader that wants to show those conversations has to
reassemble them from reply chains, members and member names. In his words: "I type something in and it gets lost in a
jungle of tool calls and assistant messages until eventually there's a stop turn and there's a final report or answer
back to me."

**The claim this effort makes true:** every ask the owner puts to any agent, typed into its terminal or answered from
a reader, is a thread on the board with a given id, holding his messages and the agent's closing replies and nothing
else, with each message's read, answered and could-not-deliver facts, in every harness the board supports. A reader,
such as a web hub that stores nothing, lists, sorts, groups and answers those threads from one read of the board.

**Goals.**

- A thread is one ask and what follows it, never one session: he asks one session several unrelated things, sometimes
  at once, and each is followed separately (his ruling, journal).
- A thread has a given, stable id; a replacement session continues a thread when handed its id, never by guessing.
- The owner is one identity across every effort, and reads every thread he is in under that identity alone.
- Who a member is, its project, effort and role, is stated once where the member is defined. What a thread is about is
  on the board too, and can change. Neither is ever parsed from names or text.
- His read state and his finished state per thread are facts on the board, so a reader derives every view.
- Where a reply is filed wrongly, a move corrects it as a fact, never an edit.

**Non-goals.** The hub itself, and any view the hub derives (sorting, grouping, "whose turn"). Recording a decision:
a decision reached in a thread stays in its source's own record, and a thread post is never one. Copying an agent's
tool calls or intermediate messages. A thread between two agents with the owner absent: agents already talk through
posts and reply chains. By the owner's word: a harness's permission prompts, interrupting a running turn, the
harness's own commands (compact, model, mode, sign-in, start, resume, end), and watching an agent work live.

**The main path is a reader, the terminal the rare one** (the owner's word). He starts an ask by picking a recipient in
the reader, and a coordinator must already be running to receive it. The terminal rule below must be settled, not
clever.

**Anti-goals.** An answer to an ask that reaches the terminal and never the board. Two unrelated asks joined by a
guess the owner cannot see or undo. A reader that must parse member names or message text to know what a thread is
about. A post or fact changed in place.

## 2. What was measured

Each harness's prompt-side and turn-end events were observed against real sessions (Claude Code 2.1.346, pi 1.10.0,
agy 1.5.30, Codex 0.170.0 embedded); the journal's "Measured" entry holds the results and where the raw events are.
The design rests on these facts:

- **F1. Whether a person typed a prompt is known for certain only at turn end, in every harness.** Only pi marks it on
  the prompt event (`input.source`). Claude Code records it in the transcript (`origin.kind`, `promptSource`), written
  after `UserPromptSubmit` and before `Stop`; Codex in the turn's `turn_trigger` and each prompt's `client_id`; agy in
  the step before the turn (`USER_INPUT`/`USER_EXPLICIT`).
- **F2. A board wake and a harness's background completion look alike** in Claude Code and agy. The board tells its own
  wakes apart because it knows the frames it handed over. Codex and pi have no background-completion turns.
- **F3. Several prompts can end in one closing reply** in every harness: a prompt typed while the agent works joins the
  running turn or becomes the next one, depending on the harness, the key pressed and the moment. In Claude Code a
  prompt typed during the final text is answered in a turn no prompt event named, so only the transcript pairs it.
- **F4. The closing reply is readable at turn end in every harness:** `last_assistant_message` on Claude Code's and
  Codex's `Stop`, the last `turn_end.message` before pi's `agent_settled`, and agy's last `PLANNER_RESPONSE` step,
  already in the transcript at `Stop`. A Codex interrupt fires `Interrupt` and no `Stop`. A Claude Code interrupt fires
  no `Stop` either, and leaves its mark in the transcript alone. A Claude Code `Stop` hook must print nothing, since
  added context continues the turn.
- **F5. A door can tell the agent something for the turn in every harness,** wakes included: Claude Code's and Codex's
  `additionalContext`, pi's `input` transform, agy's `PreInvocation` `injectSteps`.
- **F6. Keystrokes a program types into a terminal are a person's prompt to every harness,** and so to the board. So is
  a prompt given on a harness's command line.

## 3. Approaches

**One thread per session or one per ask.** A thread per session was the posting side's first proposal: the thread id
is the session's, and nothing has to decide which ask a reply answers. It lost on the owner's requirement: he asks one
session several things and loses track of each ask, and a session-scoped id cannot be continued by a replacement
session. One thread per ask was chosen, and with it the problem of tying replies to asks.

**Which ask a reply answers** (the owner's ruling, after worked examples; journal).

1. **Chosen: the agent may say, and a structural default holds where it does not.** During a turn the agent may name
   the ask its reply answers, or that a message of the owner's continues an earlier ask or starts a new one. Where it
   says nothing, the turn's messages from the owner and its reply are one ask, and a reply from a turn the owner did
   not start is posted unfiled, or as an aside. Only the agent knows which ask an answer arriving after background work belongs to.
2. **Turn structure alone.** Fully mechanical, but an answer that arrives in a turn finished background work started
   belongs to no thread, which is the problem the effort exists for.
3. **The agent posts each answer itself, with no turn-end copy.** Explicit, but rests wholly on the agent remembering,
   and duplicates what the terminal shows.

**When the owner's typed message is posted** (the owner's ruling). At turn end, with the reply, because only then does
every harness know he typed it (F1). Rejected: at once, classified from what each harness offers at prompt time, which
in Claude Code is the shape of the text alone.

**The default when the agent is silent** (the owner's ruling). One turn is one ask: the reply is one message, so a
turn is one exchange, and quick messages that land in one turn need nothing. Rejected: each message its own ask, which
makes three threads of one ask and strands or copies the single reply.

**An unattributed reply from a turn the owner did not start** (the owner's ruling). A thread of its own, one post,
whose mark says whose the turn was. It is an **aside** where the turn held a text a program declared or another
member's message, since the agent was then answering someone other than him. It is **unfiled** otherwise, as when
background work finishes, since that is most often an answer to one of his asks that the agent did not attribute. His
default view, its counts and its unread show his conversations and unfiled threads, so it holds only what is his or may
need his decision; asides are kept and listed when he asks for them. An act in such a thread makes it a conversation: a
message of his, a filing into it, or a post the agent makes to him there itself. The agent says `board ask none` of a
reply that is for no ask of his, and nothing is posted.

Rejected: posting nothing after every such turn, which leaves an answer the agent forgot to attribute in the terminal;
one unfiled thread per session, whose posts would share one read and finished state; an aside headed by the program's
text, which would put on the board a text no member wrote under some member's name, so the declaration carries an
opaque reference to where the text is kept instead, and the aside shows it; a thread's origin kept as a value of its
own, which every message and move would have to update, where the marks of its posts already say it. Its cost: an
aside that matters to him stays out of his default view until he or the agent acts in it.

**Moves** (the owner's ruling). By the owner in a reader and by the agent on his word, both writing the same fact.

## 4. The model

The board's shape stands: members, immutable posts from one member to another, facts appended beside them, one
forwarder that alone appends to the lasting record. This effort adds an owner identity, fields on a member, a given
thread on a post, repeatable facts and two doors per harness; it does not add a second store or a record kind beside
posts and facts.

### P-OWNER: the owner is one member

The installation's grants define one member for the owner, whose entry names his operating-system user. Every thread
post is from him or to him, so the threads he is in are his own traffic, which a member already reads without any
grant: **one read across every effort needs no new read grant.** A reader such as the hub runs as the owner's member.
On NATS it holds his credential through a keeper, as any member does.

Every agent that talks with him may address him, and he may address every agent. With prefix grants (§5) his
entry addresses the installation's agents by prefix, so adding an agent changes no table of his.

### P-MEMBER: a member's entry says who it is

A member's entry in the grants may carry `project`, `effort` and `role`, short texts whoever defines the member gives
it and the board never interprets. Each may be absent: a root coordinator has no project, a project's coordinator no
effort, and an installation with no coordinating system may give none. An effort is an id, not a path or a repository,
since one effort may work in several repositories.

**`board members --as <member>`** lists the members that member may address, each with its fields and its state. A
reader offers recipients from it and finds a project's coordinator by field, before any thread exists. On NATS, where
members do not hold the grants tables, the forwarder publishes what the read needs.

**The forwarder stamps every post** with the project and effort of its sender's entry, or of its recipient's where the
sender's has neither, as a post from the owner has not. So posts an agent makes itself carry them as the doors' posts
do, nothing has to pass them to a door, and they outlast the member. Rejected: the integrator giving each door the
fields, which leaves out every post not made by a door and lets a sender claim any effort.

### P-THREAD: a thread is a given id on a post

A post gains an optional given thread, `board post --thread <id>`. A post that names none keeps today's rule: a reply
belongs to its parent's thread and any other post starts a thread whose id is its own. **A thread's id is the id of
its first post**, given by whoever made that post, so it never derives from content or time and survives any session
that took part in it. A replacement session continues a thread only when handed its id: by the coordinator that
started it, or by a message of the owner's on that thread reaching it through its receiver.

A post into a given thread is refused `unknown-thread` unless the thread's first post is to or from the new post's
sender or recipient, the same answer as for an id the board does not hold. So a typo makes no thread, a replacement
session may post to the owner on a thread it was handed without a grant to read its predecessor, and nobody learns of
a thread between two others. Who posted is on every post. A member reading a thread sees the posts its grants show it.

**What a thread is about.** A thread starts with its first post's project and effort. A **`placed`** fact gives it
others: thread, project, effort, by whom, when. The latest one holds. An ask to a coordinator that becomes an effort is
placed there, by the coordinator's member or by the owner, and a reader then groups it under that effort. Its posts
keep the stamps they were made with. Only the owner and members with a post in the thread may place it. A thread is in
one effort at a time; an ask that becomes several efforts is placed in one of them.

**Fields on a post.** A sender may give a post short fields, carried verbatim and uninterpreted (§5). `project` and
`effort` are the forwarder's and refused from a sender. An agent's post that puts a question to the owner, first in its
thread or not, carries an opaque reference to it, `question: { source, id }`: the board shows it and never reads it,
and an answer that records a decision goes through the source that owns the question, never through the board.

**Attachments** are files, never bytes on the board. A member's entry may name a folder for files sent to it, as its
senders reach it and, where that differs, as in a container, as the member sees it. `board post --attach <file>` copies
the file there under the post's id and names it in the post's `attachments` as the member sees it, which the frame's
header shows. Where the entry names no folder, or the folder is not there on the sender's machine, as for a member on
another machine, the post is refused `no-attachments` before anything is posted, so no member is sent a path it cannot
read. Rejected: the sender choosing a path, since nothing tells it what the recipient can read; the path in the
message's text, which a reader would have to parse back out.

### P-RECORDED: the owner's typed message is recorded by the agent's member

The owner's message typed into a terminal reaches the board through the agent's door, which runs as the agent, not as
him. It is posted as a post **from the owner to the agent, recorded by the agent**: its `verifiedBy` is `recorded`, and
it names the recording member. The board then says exactly what it knows: that this member says the owner typed this,
not that the owner sent it. A member may record only posts from members its grants list under a new grant, `record`,
and only addressed to itself. A recorded post is delivered and read as it is recorded, since the session already had
it. A message the owner sends from a reader is an ordinary post from him, verified as the board verifies any member.

Where the owner and his agents run as one operating-system user on a local board, any of their processes can post as
him, as the board already says of a member that shares its user: `recorded` then says how a message honestly reached
the board, not that it could not have arrived otherwise. Where the owner runs as a user of his own, or on NATS with a
credential of his own, a post from him is his alone. This effort changes neither.

### P-FILED: where a post is filed is a fact, and a move is a later one

A post's thread is where it was posted. A **`filed`** fact moves it: post, thread, by whom, when. A post's current
thread is its latest `filed` fact, else its own thread. A move into a new ask files the post into a thread whose id is
the post's own id, so the moved post heads it. Each post the doors make also carries how it was filed, as a field:
`agent` (the agent said), `default` (the structural default), `unfiled` or `aside` (§3), so a reader shows which
filings to check.

Who may move a post: the owner, any post in a thread he is in; an agent's member, a post it posted or recorded. Moves
keep every other fact: read, answered and could-not-deliver are about the post, wherever it is filed.

### P-FINISHED: finished is the owner's fact about a thread

**`finished`** and **`reopened`** are facts by a member about a thread at a time. A thread is finished for a member
while its latest such fact is `finished` and nothing has been posted into it or filed into it since. So any later
message reopens it, a move into a finished thread reopens it, a move out does not, and a thread emptied by moves has
no posts and leaves every list. Each member has its own; the hub reads the owner's.

`filed`, `placed`, `finished` and `reopened` can recur for one post or thread, so each carries a given id of its
own, where `delivered`, `read` and `answered` keep the id of their post and kind. A retry with the same id is the same
fact.

**Read** stays the per-message `read` fact, written with `board read` as the owner's member when a reader shows him a
message. It alone says he saw it: `delivered`, or no `undeliverable`, says only that a reader holds it, which a reader
left running for days does while he is away. "A reply
since I wrote" is derived from his last message in the thread and the posts after it; "could it be delivered" is
never-silent's `undeliverable` fact on his message to a session (§5).

### P-TURN: one record of the turn, kept by the doors

Each member keeps one current **turn record**, beside never-silent's member record and written only by processes
acting as the member, each change by compare-and-set. It holds the id minted for each prompt with a hash of its text,
what the agent has said about filing, the texts programs declared, the posts a decided turn still has to make, the
owner's latest asks, the turns filed last, and what the board refused and the user has not been told. It holds no
prompt's text and no message handed over: those are read from the harness's own record when the turn has ended, so what
a turn held has one source. A message of the owner's counts as handed over only where the board sent it to this member,
so one pasted from another session is not answered. The prompt door and `board ask` add to it. The turn's end is decided in one change, which
puts the turn's posts in the record and takes out what they used.

Those processes are its doors, its agent, and a program that declares what it types, which runs `board typed` as the
member's operating-system user and, on NATS, with the member's credential. A program that cannot act as the member is
refused, as for any command, and what it types then counts as the owner's. Declaring gives it no new power: what can
type into a session's terminal already directs that session.

### P-DOORS: a prompt door and a turn-end door in every harness

agent-board ships both in the built door of each harness that never-silent ships, on the events listed below, and an
integrator only registers the door.

| Harness | Prompt door | Turn-end door | What the turn held, and that it ended, come from |
| --- | --- | --- | --- |
| `claude` | `UserPromptSubmit` | `Stop`, printing nothing | the transcript: prompts with `promptSource` `typed` or `queued`; its `turn_duration` entry |
| `pi` | `before_agent_start`, and `input` for a prompt that joins a running turn | `agent_settled` | the extension's own following of pi's events: a prompt once it enters the conversation, typed unless its `input` came from elsewhere than a person at a window |
| `codex` | `UserPromptSubmit` | `Stop`, and `Interrupt` | the transcript: `turn_trigger` and each prompt's `client_id`; `task_complete` or `turn_aborted` |
| `agy` | `PreInvocation`, which also keeps where each turn begins | `Stop` | the transcript's `USER_INPUT`/`USER_EXPLICIT` steps; the conversation's `status` in `conversation_summaries.db` |

agy's transcript cannot tell a prompt sent into a running turn from one typed after an abort, so its door keeps the step
each turn begins at. A prompt its harness gives back unanswered, as Claude Code does on an early Escape, belongs to the
turn it is sent in again.

**The prompt door** mints an id for the prompt, adds it to the turn record, and tells the agent through the
harness's per-turn context (F5): the id this message takes if the owner typed it, the session's open asks with their
ids and first lines, and the one command that files otherwise. It posts nothing: until the turn ends, a reader sees
the agent working and not what the owner typed.

**`board ask <thread|new|none> [--message <id>]`**, run by the agent during the turn, records in the turn record that
the turn's reply answers that ask (repeatable: the reply is filed into each ask named), or, with `--message`, that one
of the owner's messages goes to that ask (`new`: it heads its own). `none`, which takes no `--message`, says the reply
is for no ask of the owner's. It is refused `unknown-thread` for a thread the board does not hold, and
`bad-invocation` for a message the turn record does not hold.

**The turn-end door** decides and posts, from the turn record, the harness's own record of the turn and the closing
reply (F4). This is a pure rule over those values, `filing(turn)`:

1. The owner's messages of the turn are the prompts the harness records as typed by a person (F1), and any message from
   the owner the receiver handed over in the turn.
2. A message from a reader is already in its thread and stays there. A typed message the agent named with `--message`
   goes to the ask it named. The other typed messages are one ask: the first ask the agent named for the reply, else a
   new thread headed by the first of them. So "for the X thing, also do Y" followed by `board ask X` files both into X.
3. The reply goes to each ask the agent named for it, else to every ask that holds a message of this turn the agent has
   not already answered with a post of its own. In each ask it is its own post, replying to that ask's latest message
   from the owner, which writes that message's `answered` fact. So two asks handed over in one wake are never joined,
   and an agent that answers each with `board post --reply-to` gives each its own answer and nothing is copied.
4. A turn with no message from the owner and nothing said, in a session the owner has written to, posts its reply to a
   new thread of its own. It is marked `aside` where the turn spent a declared text or held another member's message,
   carrying the references of the declarations it spent, and `unfiled` otherwise.
5. Otherwise no reply is posted: the agent said it is for no ask, or the owner has never written to the session. `none`
   never withholds a reply to a message of his. An interrupted turn posts the owner's typed messages with no reply. A
   wake that only renews the board's receiver carries nothing to reply to, and its turn is not filed.

A turn's end is decided once: its posts, with their ids, and the turn's id go into the turn record in one change, before
any is made, so a retried hook posts the same posts. A door fails
open as every door does: the session goes on, and its user is told by the harness's own means of showing a message,
which agy has none of. A post leaves the turn record only once the board has answered for it: taken, or refused for
good, which the user is told. One the board was out of reach for, or holds until a forwarder decides it, stays and is
asked for again under its id at the next turn's end, before that turn is filed. Where the post a thread was to begin
with is refused, the next post into it begins it.

**A turn has ended when its harness's own record says so, not when a turn-end event fires.** Another hook can refuse
the end, and the agent then ends the same turn again with another reply; hooks run side by side, so none of them knows.
The door therefore posts once the harness records the end, and posts nothing for an end that was refused, so the board
holds the reply the turn ended with and never a draft. Claude Code's transcript gets a `turn_duration` entry when a turn
ends, and none for a refused or interrupted end. pi's `agent_settled` comes only once nothing continues the run. Codex writes
`task_complete` or `turn_aborted`, and agy sets the conversation idle, only for a real end. A harness ends a turn only
once its hooks have ended, so the hook starts the door apart from itself, and that process waits for the end. A turn
whose end no hook tells is filed, without a reply, at the session's next turn's end. A turn that began while the board
was out of reach is filed too: the prompt door keeps its name on the session's machine until a turn record holds it.
Rejected: an integrator running the door after a check
of its own, which leaves every other hook that refuses an end; and posting each end, which shows the owner drafts.

**Text a program types is declared (the owner's ruling; F6).** A program that types into a terminal pane types as
the owner to every harness. Before typing, such a program runs `board typed --as <member> [--ref <source>:<id>]
<text>` (or the text on standard input), which adds the text to the member's turn record as not the owner's. The
reference is opaque, as a question's is: where the program keeps the text, such as a relayed mail's id. Rule 1 of `filing` leaves out a
prompt that matches a declared text, and the declaration is consumed by that match. What the owner types into the same
pane is still his. Rejected: recording all typed text as his and documenting it, which files every brief and relayed
mail among his threads; and leaving the doors off in sessions a program starts, which loses what he types there.
A launch prompt on a harness's command line is marked as typed in every harness, so a program that starts a session
with one declares it the same way, before starting it.

### Worked examples

A, B and C are thread ids; *by agent* and *by default* are the filing marks a reader shows.

| What happens | What the board holds | What the owner sees |
| --- | --- | --- |
| **From a reader, the main path.** He picks a coordinator and writes "bump node in CI", then starts a second ask, "why is the release probe slow?". One wake hands over both. | A and B, each headed by his message. The agent answers each with a post of its own. | Two threads, each with its own answer. |
| The same, and the agent only writes a closing reply. | The one reply posted into A and into B. | Both answered, with the same text, *by default*. |
| **Three quick typed messages, one ask,** in one turn. The agent says nothing. | A: m1, m2, m3, reply. | One thread, answered. |
| The same, but m3 lands in the next turn, and the agent runs `board ask A`. | A: m1, m2, reply 1, m3, reply 2. | One thread, *by agent*. |
| The same, and the agent forgets. | A: m1, m2, reply 1. B: m3, reply 2. | Two threads, B *by default*. He moves B's posts into A, and B leaves the list. |
| **One typed ask, then at once a different one,** in one turn. The agent runs `board ask new --message m2`, then `board ask A` and `board ask B`. | A: m1, reply. B: m2, reply. | Two threads, *by agent*. |
| The same, and the agent says nothing. | A: m1, m2, reply. | One thread, *by default*. He moves m2 to a new ask, which m2 then heads. |
| Background work for B finishes and starts a turn. The agent runs `board ask B`. | The answer is in B. | B has its answer. |
| The same, and the agent forgets. | The answer heads C, marked `unfiled`. | C in his list, *unfiled*. He files it into B, and C leaves the list. |
| Another member's message wakes the agent, and the agent says nothing. | Its reply heads C, marked `aside`. | Nothing in his list; C among asides, when he asks for them. |
| A program declares a relayed mail with its id and types it, and the agent says nothing. | Its reply heads C, marked `aside`, naming the mail. | Nothing in his list; C among asides, linking to the mail. |
| The same, and the agent posts to him in C itself, or he writes in C. | C holds a post that is not an aside. | C in his list, a conversation. |
| The same, and the agent runs `board ask none`. | Nothing. | Nothing. |
| Background work for B finishes, and the agent names A. | The answer is in A. | A has a stray reply and B waits. He moves it to B, or tells the agent to; B shows it unread if he has not read it. |

### P-READ: the reads a reader needs

- **`board members --as <member>`**: whom the member may address, with fields and state (P-MEMBER).
- **`board threads --as <member>`**: each thread the member is in, with its project and effort, its first and last
  post, who wrote last, the member's unread count, whether it is finished for the member, how its posts were filed, and
  the fields and state of each other participant, and its kind. A thread holding nothing but replies marked `unfiled`,
  none moved, is **unfiled**; one holding nothing but replies marked `aside`, none moved, is an **aside**; every other
  is a **conversation**. It can be limited to threads not finished; to kinds; to a project; and to an effort. Without a
  limit by kind it lists conversations and unfiled threads, and asides only when asked for. Limits combine, a thread
  matching all of them, and project and effort are the thread's present ones. The board applies them before it pages.
  Limited to threads not finished, the first page also says how many threads match and how many of those hold a post
  the member has not read, so a reader can label a list it has not opened and tell of new posts without counting
  asides. Over finished threads no count is given, since they only grow.
- **`board thread <id> --as <member>`**: its posts in order, each with its own fields, its attachments, its facts and
  how it was filed.
- **`board file <post> <thread|new>`**, **`board place <thread> [--project <id>] [--effort <id>]`**, **`board finish
  <thread>`** and **`board reopen <thread>`**, each with `--as <member>`, write the facts above; `board read` writes
  read, as today. Dismissing an unfiled thread or an aside is `board finish` on it: it leaves the listing of threads not
  finished, and can be reopened.

What `threads` gives for one thread and one member is derived from that thread's posts and facts alone. The forwarder
publishes it whenever one of them changes, so a listing reads one entry per thread and never the board's history. In
the same publication it keeps each member's counts of threads not finished, by project, effort and kind. They are derived from those entries and can be made again from them. So a count costs the same however many
threads match, which matters where unfiled threads are left to gather. Rejected: counting as the read answers, which
reads every match to label a list nobody opened.

The recorder's view gains the fields, the given thread and the new facts, so a view holds threads as the board does.

## 5. What this effort needs from the others

**From never-silent** (on `main`):

- The member state record and `board state`, shown beside each thread's agent. Used as built.
- The `undeliverable` fact, on the owner's messages sent from a reader to a session that cannot be reached. Used as
  built.
- **The owner's member is in reach while a reader runs for him.** He has no harness; a reader such as the hub is his
  receiver, and renews his waiter lease with `board heartbeat`, as never-silent provides for a member with no harness.
  While it runs nothing to him is judged undeliverable; while none runs, a post to him becomes undeliverable after the
  bound, which is true, and a later read through the reader is still recorded. Rejected, at never-silent's objection:
  exempting the member, which would leave posts to him in silence whenever no reader runs. If a reader of a person
  needs a longer clock than a session, that is a per-member bound read by the same rule.
- The built door per harness, the harness contract document and each harness's flow, which this effort extends with
  the prompt and turn-end doors, the contract's new entries (where prompt origin, the closing reply and per-turn
  context come from) and one case in each harness's flow (§6).

**From the shared-board entry** (not started): structured fields on a post, and addressing by prefix. Both are on
this effort's path, so this effort builds them, in the shape that entry describes, as its first steps, and removes
them from that entry. It builds only addressing by prefix: reading by prefix and read-grant changes without a new NATS
credential stay with that entry. The owner's threads do not need them, but a reader that shows an effort's agents
talking to each other does, and is their consumer. Its other parts (letting a finished group go, one read of what
changed) are not needed. Letting a finished group go, when built, must
keep a thread the owner is in until he has finished it or the installation's rule removes it: a recorded constraint on
that entry.

**From the entry on retiring a member and reading another member's inbox** (being planned): nothing. A retired member's
threads stay listed with the stamps their posts were made with, as a member's no longer defined do, and a post to it is
refused by that entry's rule on whatever thread it is made. Both efforts change the grants, the decisions and the
published views, so whichever reaches `main` second merges the other's.

**Order.** The rules, as pure cores over values, depend only on `main`: records, grants, decisions, threads and
filing. What stores and reads them follows never-silent, which replaces how a local board's members read the record,
and so do the doors, which extend its own.

## 6. Acceptance criteria

Ids continue never-silent's. Each is a case in the package's suites; A44 is a case in each harness's flow, which runs the
installed harness against a scripted model.

| Id | Claim | Scenario |
| --- | --- | --- |
| A34 | A post may name a given thread, and a thread's id is its first post's id. | A post with `--thread` of a held post joins it; of an id the board does not hold is refused `unknown-thread`; without, today's rule holds; on both boards. |
| A35 | Fields are carried verbatim. | A post's fields are shown by `show`, `posts`, `listen`, `thread` and the frame's header, unchanged; a sender's `project` or `effort` is refused. |
| A36 | Addressing by prefix. | A member granted a prefix may address every member under it and none outside, on both boards, including a member defined after its credential was issued. |
| A37 | A recorded post says what the board knows. | A member granted `record` for the owner posts from the owner to itself, `verifiedBy: recorded` naming it; recording for another member, or to another recipient, is refused `not-granted`. |
| A38 | Where a post is filed is its latest `filed` fact. | A move changes the post's thread and keeps its read and answered facts; a move to `new` makes the post head a thread with its id; an agent moving a post it neither posted nor recorded is refused. |
| A39 | Finished is derived from facts and reopened by any later post or filing. | Finished, then a post: open; finished, then a move in: open; finished, then a move out: finished; a thread emptied by moves is not listed. |
| A40 | `filing(turn)` files each turn as ruled. | Hand-written turns: one prompt; three prompts in one turn; the agent naming an ask, two asks, and `new` for one message; a reader's message in the turn; messages from a reader on two threads in one turn, answered by the agent's own posts and not; a turn with no message of the owner's silent (unfiled), and said to be for no ask (nothing); the same turn spending a declared text, or holding another member's message (an aside, carrying the declarations' references), and with both a declared text and a typed prompt of his (his prompt and the reply filed as usual); an interrupted turn; a retried turn posting the same ids. |
| A41 | Each harness's turn-end door reads the turn as its row says. | Each harness's reader of a turn, a pure core, given the recorded events and transcripts of every case the probes measured (typed, typed while busy, wake, background completion, slash command, an end another hook refused) files the owner's messages and the reply as `filing` decides. |
| A42 | The prompt door tells the agent its ids, and posts nothing. | For each harness's recorded prompt events, the door's answer carries the minted id and the open asks in that harness's context shape, and no post is made; the Claude Code `Stop` door prints nothing. |
| A43 | One read gives a reader every thread the owner is in, across efforts. | Threads with agents of several efforts under the owner's member alone, no other grant: `threads` lists each with fields, last writer, unread, finished and each agent's state; limited by kind it lists that kind alone, page by page, and with no such limit it lists conversations and unfiled threads and no aside; an aside he writes in, files into, or the agent posts to him in, is then listed. Limited to one effort's unfinished conversations, it lists those alone, and its first page counts them and those with an unread post; a finish, a read and a placing each change the count. |
| A44 | Each harness posts the owner's ask and the agent's reply into one thread, against a real session, in every full gate. | One case, written once, in every harness's flow: a typed prompt and its reply land in one new thread with the member's project and effort; a second prompt the agent files into the first ask with `board ask` joins it. |
| A45 | A member's entry says who it is, and every post is stamped from it. | `members` lists only whom the member may address, with fields and state, on both boards; a post by `board post` and one from the owner both carry the agent's project and effort; changing the entry changes no earlier post; two tables giving a member different fields are a fault; a member and a thread with no fields are listed. |
| A46 | What a thread is about is its latest `placed` fact. | A thread with no effort, placed in one, is listed under it; placed again, under the other; its posts keep their stamps; a member with no post in it is refused. |
| A47 | An attachment is readable by its recipient or the post is refused. | A file attached for a member whose entry maps two paths is read by the path the post names; with no folder, or one not there, the post is refused `no-attachments` and nothing is posted. |

## 7. Left to the builder

- The shape of the turn record on each board, and how a door matches the harness's transcript entries to the ids it
  minted at prompt time.
- The keys of a member's entry, and how the forwarder publishes members on NATS.
- How many open asks the prompt door lists, and the wording it tells the agent, within P-SELF-EXPLAINING.
- The shape of the `filed`, `placed`, `finished` and `reopened` records and their ids.
- The output shape of `members`, `threads` and `thread`, and how `threads` is paged.
