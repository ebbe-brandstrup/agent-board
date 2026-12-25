# Roadmap

What this project builds next, soonest first. A shipped entry is removed rather than ticked, so this file shows only what is still ahead.

[`TODOS.md`](TODOS.md) holds short-horizon cleanups, [`TECH_DEBT.md`](TECH_DEBT.md) holds compromises that shipped, and [`FUTURE_IDEAS.md`](FUTURE_IDEAS.md) holds ideas no entry here owns.

## Next

### Retiring a member, and reading another member's inbox

An installation whose coordinators start short-lived agents needs both to run on the board alone: one to close an
agent's mailbox when its work is done, the other to see what its agents have not read. Members read published views of
the record, never the record itself, so both are designed on those views. This effort also brings `CHART.md` back
within its size budget.

- **Retiring a member.** A new post to a retired member is refused with a reason naming whom to write to instead.
  Its unread messages are closed as returned, with their senders told and the text kept.
- **Reading another member's inbox under a grant of its own.** For example, a coordinator lists what is unread for
  the agents it started, and what they were sent, received and answered.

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

### One command to try a real harness, inside the tests' sandbox

An agent working on the board often has to see what an installed harness does before it builds on it. Run by hand, the
harness uses the developer's own home, logins and sessions unless every setting is remembered. One command starts a
supported harness as the full gate does: with a home, configuration and board in a temporary folder, a scripted model,
and the sandbox that refuses writes outside that folder. It hands the terminal to whoever ran it and removes the folder
afterwards. It adds no second setup beside the one the harness flows use.
