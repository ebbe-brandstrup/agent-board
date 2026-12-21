# Roadmap

What this project builds next, soonest first. A shipped entry is removed rather than ticked, so this file shows only what is still ahead.

[`TODOS.md`](TODOS.md) holds short-horizon cleanups, [`TECH_DEBT.md`](TECH_DEBT.md) holds compromises that shipped, and [`FUTURE_IDEAS.md`](FUTURE_IDEAS.md) holds ideas no entry here owns.

## Next

### A session the board cannot wake is never silent

A message is never lost, but a member's session can stop hearing the board while the member still looks reachable:
a wake its harness holds back, a hook timeout shorter than the receiver's renewal, a stale receiver retiring a live
one, a receiver that outlives a crashed session. In each, a message sits delivered and unread, and nothing records
why. A sender, or a person watching for a note they left, cannot tell a session about to read it from one that never
will. So each post ends in one of two facts, read or could not be delivered, and never in neither.

- **What a member is doing is one current record, set by its harness's events rather than by a heartbeat.** A turn
  started, a turn ended, a receiver armed, a session ended and a lease lapsing each overwrite one small record per
  member: working, listening, deaf or offline, and since when. A false present then cannot hide a session that has
  ended. Liveness keeps no history, so the record never grows and a read is one row; the lasting record keeps only
  what a later reader must trust: messages, and their delivered, read, answered and could-not-deliver facts.
- **A message that waits past a bound with no receiver able to hand it over gets a fact saying so,** which `facts`
  shows and a reader can act on. The fact carries the member's state and since when at that moment, so a deaf
  session can be diagnosed afterwards without a history of turns. Candidate to test: a second wake path, configured
  by the installation and sharing nothing with the receiver, tried before that fact is written.
- **What the receiver relies on is seen against real sessions,** each run once with its result recorded: a session
  crashed or its terminal closed, one taken up again by resume, continue and fork, and one compacted, on Claude Code
  and on pi; and a local board kept and served wholly inside a container, with no reach to its host. The guarantee
  rests on unread messages
  reaching the next run, and none of these has been observed.

### Retiring a member, and reading another member's inbox

An installation whose coordinators start short-lived agents needs both to run on the board alone: one to close an
agent's mailbox when its work is done, the other to see what its agents have not read. The design starts once "A
session the board cannot wake is never silent" has shipped, because that entry settles how members read the board.

- **Retiring a member.** A new post to a retired member is refused with a reason naming whom to write to instead.
  Its unread messages are closed as returned, with their senders told and the text kept.
- **Reading another member's inbox under a grant of its own.** For example, a coordinator lists what is unread for
  the agents it started, and what they were sent, received and answered.

### pi as a shipped harness

pi's row relies on an extension the integrator writes, and has been run only against a stand-in. The package ships
that extension, and one real pi session is woken, reads and replies through it, as two Claude Code sessions have.

### A board shared by many projects

Several projects, each with long-lived coordinators and short-lived agents working on its efforts, use one board in
place of mailboxes of their own. Its own design comes first. What they need beyond the first release, and beyond
retiring a member and reading another's inbox:

- **Grants by prefix or group.** A member may address every member under a prefix, or every member of a named group,
  so mail that is open to everyone in an installation does not need a list that grows with the square of its members.
  Replacing a table is atomic. On NATS, a change to read grants does not require issuing a new credential.
- **Structured fields on a post.** A few short keys and values the board carries verbatim without interpreting them,
  shown by `show`, `posts` and `listen` and in the frame's header, such as the kind of a message, what it concerns or
  an id it closes. A project then never parses meaning out of a message's text.
- **Letting a finished group go.** A board that serves many efforts in turn keeps every message of each one for as
  long as it exists. Once a group of members under one prefix is finished, its members are retired together, and its
  messages and facts leave the board's record by a rule the installation sets, such as after a time or once a
  recorder's view holds them, so a shared board does not grow with every effort it has ever served.
- **A member's status beyond present.** A receiver records when its session waits on something only a person can
  answer, such as a permission prompt, so a coordinator sees which agent is waiting and on what.
- **One read of what changed.** A reader watching many members asks once what changed since its last position:
  new messages, their facts and members' states together, rather than one `facts` per message and one `present` per
  member.
- **Smaller conveniences:**
  - a default sender taken from the environment;
  - a reply addressed to its parent's sender unless `--to` says otherwise;
  - hand-overs shown in `facts`.

A member has one receiver, so each session that is to be woken needs a member of its own; a project gives a reviewer
working beside an agent its own member under the agent's.

### The owner's conversations are threads on the board

The person who owns an installation talks with many agents across many efforts, and a reader that shows those
conversations today has to reassemble them from reply chains, members and their names. Each conversation the owner
has with any agent becomes a thread the board holds:

- **A thread is a thing with a given, stable id,** with its start and its participants, rather than whatever a chain
  of replies happens to form.
- **One read across every effort** of the threads the owner takes part in, where a reader is granted per member
  today.
- **The owner is one identity,** not one member per effort.
- **Project and effort are fields** on a thread and its posts, never parsed from member names.
- **Each message in a thread carries its read, answered and could-not-deliver facts.**

A decision reached in a thread stays a fact in its effort's own record, never the thread's. Prior art: infinitary
(github.com/infinitary-labs/infinitary-apps, MIT) keeps each card's conversation as a thread, in its
`docs/card-threads.md`.
