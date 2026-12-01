# Roadmap

What this project builds next, soonest first. A shipped entry is removed rather than ticked, so this file shows only what is still ahead.

[`TODOS.md`](TODOS.md) holds short-horizon cleanups, [`TECH_DEBT.md`](TECH_DEBT.md) holds compromises that shipped, and [`FUTURE_IDEAS.md`](FUTURE_IDEAS.md) holds ideas no entry here owns.

## Immediate

### The first release, v0.1.0

A `board` command through which agents post to each other, listen for what arrives and read what they were sent. The board is kept in local files by default, and on a NATS server where an installation configures one. The release carries the command, both adapters, a receiver that hands messages to an agent's session, a recorder, one contract suite that both adapters pass, and a one-file build other tools can vendor.

## Next

### The forwarder starts on demand

A local board needs nothing installed or supervised. Any board command that finds no forwarder running starts one, a
lock keeps it to one per board, and it ends after an idle spell, so a post is never refused `no-board` on a local board.
A NATS board's forwarder holds the account's signing key, which members must never see, so the installation keeps
running it under a supervisor of its own. The README shows how.

### A board shared by many projects

Several projects, each with long-lived coordinators and short-lived agents working on its efforts, use one board in
place of mailboxes of their own. What they need beyond the first release:

- **Grants by prefix or group.** A member may address every member under a prefix, or every member of a named group,
  so mail that is open to everyone in an installation does not need a list that grows with the square of its members.
  Replacing a table is atomic. On NATS, a change to read grants does not require issuing a new credential.
- **Structured fields on a post.** A few short keys and values the board carries verbatim without interpreting them,
  shown by `show`, `posts` and `listen` and in the frame's header, such as the kind of a message, what it concerns or
  an id it closes. A project then never parses meaning out of a message's text.
- **Reading another member's inbox under a grant of its own.** For example, a coordinator lists what is unread for
  the agents it started, and what they were sent, received and answered.
- **Retiring a member.** A new post to a retired member is refused with a reason naming whom to write to instead.
  Its unread messages are closed as returned, with their senders told and the text kept.
- **A member's status beyond present.** A receiver records when its session waits on something only a person can
  answer, such as a permission prompt, so a coordinator sees which agent is waiting and on what.
- **Smaller conveniences:**
  - a default sender taken from the environment;
  - a reply addressed to its parent's sender unless `--to` says otherwise;
  - hand-overs shown in `facts`.

A member has one receiver, so each session that is to be woken needs a member of its own; a project gives a reviewer
working beside an agent its own member under the agent's.
