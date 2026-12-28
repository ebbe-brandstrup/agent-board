# Roadmap

What this project builds next, soonest first. A shipped entry is removed rather than ticked, so this file shows only what is still ahead.

[`TODOS.md`](TODOS.md) holds short-horizon cleanups, [`TECH_DEBT.md`](TECH_DEBT.md) holds compromises that shipped, and [`FUTURE_IDEAS.md`](FUTURE_IDEAS.md) holds ideas no entry here owns.

## Next

### The README says how a member is retired and an inbox is read

The board retires a member and lists another member's inbox, and `README.md` names only the `board inbox` command. The
commands' own help carries the contracts; what a person who runs an installation needs to be told is missing:

- **Retiring a member.** A member's entry in the grants table names its successor as `retiredTo`. The entry stays while
  anyone may still write to the member, and so does its place in others' `address` lists, since a sender is told whom to
  write to instead only then; others' `read` and `inbox` lists may drop it. The successor's entry stays while a member is
  retired to it. A returned message cannot be un-returned, and a post refused meanwhile is posted again under a new id.
- **When it takes effect.** On a local board, once a forwarder runs, which any board command of the board folder's owner
  starts. Where the system starts the forwarder on a request, its recipe watches the board's `grants` folder beside the
  outboxes, and a table is changed by renaming the new one over it. Each recipe is seen to start an idle board's
  forwarder on such a change, on its own platform, before the README gives it.
- **Reading an inbox.** `inbox` in a member's entry lists whose inboxes it may read. On NATS a credential carries the
  grants it was issued under, so agents are best defined and granted before the credential that is to cover them is
  issued. A grant only added needs no revocation; `board revoke` refuses every credential issued before it, so it comes
  before the new one is issued.
- **What answers and refusals now say.** `board post` can be refused `retired`; `state`, `present`, `heartbeat` and
  `members` give `retiredTo`; a message's outcome is its read, else its return, else its undeliverable fact; `board show`
  gives a message to a reader of its recipient's inbox too; a credential may read granted inboxes; `board listen` still
  gives a returned message, and one it gave stays unread until it is marked read.
- **The recorder.** Its view keeps which board it was read from. It is refused (`bad-view`) on another board, and on its own
  once an older copy of it was put back; its kinds include `returned`, whose row names the successor. A recorder granted
  a member's inbox also records what was sent to that member.
- **Where the README knows only a read and an undeliverable fact.** What `board facts` gives, the paragraph that says an
  answer explains what its facts mean, "A receiver settles nothing; a message is settled by its read", and what
  `board thread` shows of each message all leave out a returned one.
- **Setting up a NATS server.** `max_control_line` is 1 MiB, not 64 KiB. An installation with a shorter line sets it and
  reloads the server (`nats-server --signal reload`), which ends no connection, before it issues credentials. A shorter
  line does while every credential is 4 KiB shorter than it, and `board issue` says when one is not. The line lets a client
  that has not logged in hold that much of the server's memory, whichever account it is for, so `max_connections` is bounded
  by that memory, with room for each member's receiver and commands, the forwarder, recorders and other accounts. Only
  trusted networks reach the server, and a member on a slow link with a long credential needs a longer `authorization`
  timeout.

### A program can show its owner every conversation on the board

A page or a tool that reads the board for its owner can show the owner's own threads, and cannot show the rest cheaply or
whole. It is the first work after the next release, and its own design comes first. What is missing:

- **The threads between agents.** A reader granted a member's messages lists and reads those threads a page at a time,
  with their facts. `threads` and `thread` give only messages to or from the reader, whatever its grants, and `posts`
  gives a member's whole history at each read, with facts one call a message.
- **What each thread is about.** The list gives its first line or a title, with no `show` call for each thread.
- **Whether anything changed.** A reader asks once and learns that nothing did, without reading a list again.
- **What a release keeps.** What a reader can rely on in the answers within one release line is stated.
- **A bound on `post`.** A caller learns within a stated time whether its post is delivered, waits or is still being tried.
- **A read that starts nothing.** Listing threads on a local board starts a forwarder, so an open page keeps one running.
- **Later.** A participant leaves a thread, and messages are found by their text.

### Sessions join on their own, and several members discuss in one thread

A person who runs many agent sessions on one machine wants each to be on the board without setting it up by hand. Today a
session is on the board only if it is started with its member's name and that member is in a grants table the person
writes. Its own design comes first. What is missing:

- **Joining.** One environment variable opts a user's sessions in, so that each new session of any supported harness
  takes an identity and its grants by itself. Another names the board, and with none it is the user's own local board.
  The board gives this itself, so that a plugin, a hook or a dispatcher built on it only turns it on. A session already
  running can be brought on.
- **Group threads.** Several members take part in one thread, which the owner can ask an agent to start and can follow.
  A thread is between a message's sender and recipient.

### A board shared by many projects

Several projects, each with long-lived coordinators and short-lived agents working on its efforts, use one board in
place of mailboxes of their own. Its own design comes first. What they need beyond what the board does:

- **Reading by prefix or group.** A member may read every member under a prefix, or of a named group, as it may address
  every member under a prefix. A reader that shows how an effort's agents talk with each other needs it. Replacing a
  table is atomic. On NATS, a change to read grants does not require issuing a new credential.
- **Letting a finished group go.** A board that serves many efforts in turn keeps every message of each one for as
  long as it exists. Once a group of members under one prefix is finished, its members are retired together, and its
  messages and facts leave the board's record by a rule the installation sets, such as after a time or once a
  recorder's view holds them, so a shared board does not grow with every effort it has ever served. A thread its owner
  has not finished is kept until they finish it or that rule removes it.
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

### Posting a turn that was stopped as its session ended

A prompt whose turn its owner interrupts is on the board only once the session has another turn, so it is missing where they
then quit for good. It is posted in every supported harness, whether the session ends by its exit, a closed window or a
kill. What each harness lets the board do at a session's end is measured first: agy has no event for it, and a receiver
that watches the harness's process may be the one way that serves all four. `KNOWN_LIMITATIONS.md` tells the board's users until
then.

### One command to try a real harness, inside the tests' sandbox

An agent working on the board often has to see what an installed harness does before it builds on it. Run by hand, the
harness uses the developer's own home, logins and sessions unless every setting is remembered. One command starts a
supported harness as the full gate does: with a home, configuration and board in a temporary folder, a scripted model,
and the sandbox that refuses writes outside that folder. It hands the terminal to whoever ran it and removes the folder
afterwards. It adds no second setup beside the one the harness flows use.
