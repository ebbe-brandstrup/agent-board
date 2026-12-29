# Roadmap

What this project builds next, soonest first. A shipped entry is removed rather than ticked, so this file shows only what is still ahead.

[`TODOS.md`](TODOS.md) holds short-horizon cleanups, [`TECH_DEBT.md`](TECH_DEBT.md) holds compromises that shipped, and [`FUTURE_IDEAS.md`](FUTURE_IDEAS.md) holds ideas no entry here owns.

## Next

### Watching the grants folder on a multi-user local board

On a local board shared by several operating-system users, the systemd and launchd recipes in
[`docs/local-and-nats.md`](docs/local-and-nats.md) start the forwarder when a member writes to its outbox, not when a
grants table changes to retire a member. Verify a `PathChanged` / `WatchPaths` entry for the board's `grants` folder
(with tables replaced by rename) on Linux and macOS respectively before adding it to those recipes.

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

### Each agy conversation knows whether its own receiver attached

With several conversations at work in one agy process, one can be left without a receiver until its user types, as
[`TECH_DEBT.md`](TECH_DEBT.md#an-agy-conversation-can-be-left-without-a-receiver-where-another-conversations-took-its-place-unseen)
records. The cause is that a member's record holds one receiver, the last to attach, and a conversation's hooks read it
to tell whether theirs did. The fix removes that cause: a conversation's attaching is kept where only that conversation
writes. It follows the next release and the work waited on from the entry above.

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

### The board is written in TypeScript and its types are checked

The board is plain JavaScript. Many of its modules describe their types in comments that nothing checks, so a change in
one part does not say what it broke in another, and agents are who change it. No design chose the language. Its own
design comes first. What is wanted:

- **TypeScript throughout**, checked strictly by both gates.
- **The same way of running.** The board still runs on the Node version it requires, and the committed build still works.
- **Measured first.** The type checker is run over the comments as they stand, to size the work.

It starts after the next release and the work waited on. It changes nearly every file, so no other change to the board is
in flight beside it.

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
