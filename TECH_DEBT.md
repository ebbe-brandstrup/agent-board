# Tech debt

Compromises that shipped with a known, accepted downside. Each entry says what was accepted, what it costs, and what would justify revisiting it.

## The local board's read grants are enforced by the command, not the file system

The board's record is shared and its members can read it, so a member that bypasses the `board` command can read traffic its grants do not cover. Posting as another member is still refused (by the forwarder's grants, and by
the file system where members are distinct users), and NATS enforces read grants on the server, short of the volume
and timing the next entry describes. The `board` command itself answers by the grants: `show`, `read`, `facts` and a
reply treat a message the member may not read as one the board does not hold. Revisit when a local
installation must keep members from reading each other's traffic: the forwarder would then keep a derived view per
reader, posts and facts alike, and the record would be readable by the forwarder alone.

## On NATS, a member can infer the board's overall volume and timing

The server reports a stream sequence with what a member reads and writes: the acknowledgement of a write to its own
slot or its own unread key, and the sequence of a record it gets. Each sequence counts everything the stream holds,
so a member that polls them learns how many posts, requests and records the whole board has, and when they grew. It
learns no sender, recipient, id or text of a message it may not read. The owner accepts this. Revisit when members
on one server must not see each other's activity levels: the forwarder would then write each member's records to
streams of that member's own, so a sequence counts only what the member may read.

## On NATS, an idle board still asks the server a few times a second

A waiting receiver looks for its member's unread messages and checks that it is still the armed receiver once a slice,
twice a second; each look makes, reads and removes a consumer of the member's own, so a view's name is held no longer
than the look, and each check reads the member's record the same way, through a consumer the stream's leader answers, so
it sees the receiver's own arming. A forwarder asks once a pass whether any request waits, however many members there
are, and once for each other thing it follows, such as what was posted since. The cost follows the number of waiting
receivers and of forwarders, never the board's history. Revisit when an
installation has enough waiting receivers that this load shows on its server: a receiver would then wait on a
subscription the server wakes, and a forwarder on one consumer of every slot.

## Where members are distinct operating-system users, one member can claim a post id another queued

A queued post's id is its outbox file's name, which other members can read, and the board records one post per id. A
member that copies that name into its own outbox before the forwarder decides the first can have the original refused
as `id-reused`. The window is one forwarder pass, it needs a member acting against another, and it delays a post
rather than impersonating its sender. Revisit when a local installation hosts members that cannot be trusted not to
interfere with each other: a post's identity would then be scoped to its sender, or outboxes made unreadable to other
members.


## A process outside the board that holds the local record open holds every later commit

Only a forwarder opens the local board's record, `record.sqlite`, and members never do. It holds the record for writing
through each commit and while it writes views, so no two forwarders write views at once. A forwarder stopped part way
through either, as by a debugger, a terminal's suspend or a sleeping machine, keeps the record locked, but only until
its lease lapses. Its lease names its process by host, process id and start time from the first look that reads the
start time, and every later lease carries it on until a forwarder sees it gone, or sees it is its own process. Whichever
forwarder holds the lease and finds the record held ends it, so the operating system lets the record go, however many
forwarders held the lease in between. A forwarder its lease does not name yet is not ended, as the entry "A forwarder
whose start time is not read cannot be ended while unnamed" says. Apart from the race in the entry "A forwarder ending a
stopped one may signal a process id given to another process", a process that is not such a forwarder is never ended, so
another program holding the record open, such as a person's `sqlite3` in a transaction or a running query, a slow export
or SQLite's `.backup`, holds every commit until it lets go. The forwarder waits for it and keeps its lease, so posts
wait unanswered, each up to its command's time limit, and nothing is decided or written in the meantime; the board goes
on by itself once the program lets go. The same holds for a stopped forwarder on another host, where the board folder is
shared between hosts: no process here can end it, so it is carried on until a forwarder on its own host ends it, and a
forwarder here waits until it goes on or is ended there. Revisit if the record is opened by tooling as a routine, if a
board folder is shared between hosts, or if a local installation hosts members who must not be able to obstruct each
other: the record would then be readable by the forwarder alone, and a waiting forwarder would give up its lease after a
bound, answering posts `queued`.

## A forwarder whose start time is not read cannot be ended while unnamed

A forwarder names its process in its lease by host, process id and the start time its host reports for it, and a later
forwarder ends it only by that name. The forwarder looks at its start time before it opens the record and again after
each renewal until the look reads it, so its name lands with the next renewal and no look delays one; it never waits for
it: it works unnamed meanwhile, so the board's progress never depends on the look. While it is unnamed, a forwarder
stopped holding the record is not ended: it holds every later commit and view until it goes on or is ended by hand, as
"A process outside the board that holds the local record open holds every later commit" describes for a program outside
the board. This holds on every platform for as long as the look fails, as where a loaded machine cannot run the look or
an environment refuses it, and always on a platform whose start times the board does not read, which is any but macOS
and Linux. Revisit if the board is run on another platform, or if a look is seen to fail for long: reading the start
time there, or a cheaper look, closes it.

## A forwarder ending a stopped one may signal a process id given to another process

A forwarder ends an earlier one that still holds the record by looking at the process its lease names, by host, id
and start time, and then sending SIGKILL to that id. The look and the signal are separate steps. An earlier forwarder
that exits between them, its id given at once to another process of the same user, would leave that process killed.
The window is the look's whole duration: on Linux a read of `/proc`, and on macOS a run of `sysctl` as a child
process that reads the whole process table, which a loaded machine can make take seconds. The earlier forwarder is
one whose lease lapsed, stopped, hung or only slow under load, so it may be running when the look begins. Linux
closes the gap with a pidfd, a handle that names one process for as long as it lives, but Node exposes no way to
open or signal one, and macOS has no equivalent. Revisit if Node exposes pidfds, which close it on Linux, or if a
process is seen killed this way.

## Members read the views of another record until a forwarder's first pass after it is put in place

The views say which record they describe by the record's tokens, and only a forwarder can compare them with the record,
as members never open it. Where another record is put in place under the views, as when an older copy of
`record.sqlite` is put back, or the record is removed and a forwarder makes a new one, the forwarder sets those views
aside and publishes the record in place. Members are refused or wait while it publishes a copy put back, and read an
empty board while it makes a new record, which is true of a board with no record. Between the record changing and that
forwarder's first pass, a member's command reads the views as they are: it may show, or hand a session, a message only
the record before held. Members could tell only by a witness of the record they can read without opening it. A
forwarder left running while `record.sqlite` is replaced by another file goes on writing into the file it opened, and
publishing from it, for as long as it keeps its lease, so posts it delivers are lost from the new record. One whose
lease another has taken over can, as it goes on, still change the views of the new record once. Members are then
refused, or read the old record there, until the new record's forwarder repairs it: at its next pass where the mark no
longer vouches for the views, otherwise once its check reaches the commit, and for a view the new record never writes,
once the member it belongs to gets a newer one or the `views` folder is removed. `KNOWN_LIMITATIONS.md` has the owner
end every forwarder before replacing the record. Revisit if records are put back or remade as a routine, as by a backup
tool: the record could then publish its last commit's token where members read it, beside the record, and every read
compare the mark with it.

## A view lost below the mark that no other view names reads as absent until the forwarder checks it

The forwarder checks the views every pass against the record, one commit's views a pass, from the mark down and round
again, and makes any view that is lost or damaged equal to the record's. Where it got to is kept in the forwarder lease,
so the next forwarder goes on from there: while forwarders run, every commit is checked within as many passes as the
mark has commits, a pass every watch interval, however long each forwarder lives. Where the mark is lost or damaged, or
names another history, as when an older copy of the record is put back, or where a write fails
as a folder of the views went away under it, every view is set aside and published again from the first commit, in a folder that takes the
views' place whole. That costs some 50 to 120 ms a commit, nearly all of it waiting for the disk to sync each view, and
members are refused and no request is decided while it runs. A removal of the whole folder that fails part way, as `rm -rf`
does where the forwarder adds a commit's views meanwhile, can leave the mark over views that are gone; the check then
repairs them a commit a pass like any other lost view. Revisit the cost if boards of thousands of commits are seen to
lose their views: the views being made could be synced once, before they are put in place. A member's read
that meets a lost or damaged view where another view names it, or a lost mark or head where the board shows it had one,
is refused `bad-record`, saying the forwarder publishes it again, or, in a wait such as `listen`, waits for it. A view
no other view the member reads names cannot be told from one never written: a lost link of a message the member's head
no longer lists, which `board facts` and `show` then answer as a message the board does not hold, and a lost page, which
`board posts` and the recorder then read without its records. Such a read is wrong until the check reaches the commit,
which on a board of many commits takes that many passes of a running forwarder. Revisit if a member is seen to act on
such an answer, or if views are lost other than by hand: a member would then need a witness for every absence, or the
views a way to say they are whole.

## Some damage to the board's record is told late, to fewer than it concerns, or not at all

The local record finds a message by its id, its sender, its recipient, its place in the record and in each one's
history, and the commit that recorded it. Damage to the message's text, or to its commit or its place in the record
where what is there is none the board has, is told to everyone who may read the message and to the forwarder's
operator. The rest is told to fewer:

- **To the operator alone:** an id, a sender or a recipient that is none a message or a member can have, and a place in a
  history that the message cannot have there. The message is then missing from that history, such as its sender's
  posts, and its recipient is still given it, unless the damage is to the id or the recipient.
- **To nobody:** a value changed into another the board could hold. A recipient or a sender changed into another member's
  id is told to that member, as a message that cannot be read, and to nobody as what it is. A place in a history
  changed into another puts the message out of order there, and a read that goes on from a place can pass over it. A
  commit changed into another the board has is not seen, and the message reads as before.
- **No place left:** a place in the record changed into the last the board reads, about 4.5 quadrillion, leaves no
  place for the posts after it. Each later post, from any member, is refused `board-failed`, saying that asking again
  may meet the same and to tell whoever runs the board, and the forwarder's output says that the record had no place for
  it and what to do; every other request goes on. Revisit if it is seen: the forwarder could
  give the rows past the damaged one places of their own.
- **Removed by hand:** a post's or a fact's row removed from the record leaves the link to it among the views, as the
  check writes again what the record names and the record no longer names that link. Where a post's row was removed,
  asking for the message is refused `bad-record` for good, saying the record no longer holds what the view names, a read
  of it answers that the board does not hold it, and its facts answer as before. Where a fact's row was removed, asking
  for the message's facts is refused the same way, for good. A list the message belonged to is
  then refused whole, or given without the message and without saying so, and which of the two depends on the list and on
  the message's place in it: with three messages in one thread, `board thread` was refused wherever the message stood, while
  `board inbox` and `board posts` were refused with the oldest post removed and gave the other two with a later one
  removed. Revisit if it is seen outside a test: the check could remove the
  links its commit's file named before it was written again.
- **Late:** a commit changed into a fraction, such as 2.5, is told only once the check reaches it, seconds later on a
  board of a few commits, and the message reads as delivered until then.

On NATS the same holds of a record removed by hand or written by its administrator, where the forwarder alone is told:
a message whose index record is absent shows whole while a read of it, or a reply to it, answers that the board does not
hold it; a sender posting again under the id of its own post whose record is absent is refused `id-reused`, as for a
different post; and a forwarder's own key written unreadable has posts answered `queued` with `no-forwarder` for a few
seconds while that forwarder runs, until it writes its key again. Nothing is lost in any of them.

In each of these, every other message and member goes on as before. The board's own count of its commits and the
tokens its views are trusted by belong to no message: a damaged count stops the forwarder, which says that the count is
damaged and what to do, and every member's post or read is answered that the forwarder failed, as for any record no
forwarder can serve; a damaged token has every view published again. Likely only after a disk failure or an edit by hand. Revisit if
such damage is seen: the record could hold a checksum of each row, so a damaged row is known from a whole one whatever
it holds.

## A large commit's publication, and each check of it, hold up the next decisions

A pass records every request it decides as one commit, then publishes that commit whole, and checks one commit's views
whole, so the time each takes grows with how much the commit recorded. A backlog of thousands of requests, as one left
while no forwarder ran, makes one such commit. Its publication takes seconds to minutes on a loaded machine, and so
does each check of it, which comes round once per round of the check, and every pass while the mark names that commit
alone. Posts and reads made meanwhile wait for the next pass to decide them; nothing is lost, and the forwarder reports
its progress and keeps its lease throughout. Measured: checking a commit of 10,000 posts took 6.3 s at a load of about
40, and publishing one of 3,000 posts about 20 s at a load of about 60. A member retired with a long mailbox makes such a
commit too, as all that waited for it is returned at once: with 1,000 messages unread, a post by another member waited
about 22 s. An agent closed as its work ends seldom leaves more than a few. Revisit if decisions are seen to wait behind a
large commit: bounding a pass's publication and check by work, a slice of a commit at a time, rather than by commit,
bounds the wait whatever the commit's size.

## A stale receiver can retire a live session's receiver in the moment before it arms

A receiver checks that its session is alive and then arms, which retires the member's earlier receiver. A receiver
whose session dies, or whose process is stopped, between that check and its arm (one file write where an orphaned process passes to the system's first process; the receiver's whole start where a service manager or a container's first process adopts orphans instead) retires a live session's
receiver for nothing. The live session then hears nothing until its next prompt (an idle session until someone types to
it, a long-running receiver until it is started again). Its member reads `deaf` meanwhile, and a message to it gets its
undeliverable fact and waits unread for that prompt. Revisit if members are seen going deaf this way: arming would then have to be decided by something
that can see both sessions, such as the forwarder checking a receiver's session when it reads the armed record.

## A receiver wrapped by a shell the board does not list outlives a crashed session

A door and a receiver look past the shells that wrap a hook's command (`sh`, `dash`, `bash`, `zsh`, `ash`, `ksh`,
`mksh`, each given a command or a script) to the harness process above them, and judge the session's end by that
process's identity. A hook run through any other program, such as `fish -c` or `env` with a shell after it, puts that
program between the session and the receiver as if it were the harness, so a session that crashes leaves its receiver
running while the wrapper lives, and the member reads `listening` with no session behind it. The next message is handed
to nobody and ends that receiver; the member then no longer listens, the message gets its undeliverable fact, and the
member's next session reads it. Revisit if
a harness or an installation is seen wrapping its hooks in another program: add it to the list the doors read, or take
the harness from a process id the harness passes its hooks, where one does.

## A member's wake record keeps what each session's run was handed until it is read

The wake record holds, for every session of the member, the messages its current run was handed and has not read. A
message leaves it at the next commit after its read is recorded, and a session's entry empties only as its messages
are read or a new run of it starts. A session that ends without reading what it was handed, for any harness, leaves
its entry behind, and every look and every commit reads the record whole. So the record is bounded by the member's
unread messages times the sessions they were handed to, not by its history. Revisit if a member's record is seen grow: an entry could go once its
session's receiver has been retired for longer than any run lasts.

## A hand-over that fails is not retried in the same run

A receiver of Claude Code or pi commits its wake and then hands it over by exiting, which is what keeps a run of a
session from being handed one message twice. The hand-over fails where the session is gone before it shows the text: one
closed, killed or crashed between the receiver's exit and the model taking the text. The run is not handed the message
again. Taking the session up again starts a new run, which is, and otherwise the message waits for the member's next
session, and its sender gets its undeliverable fact. Codex is not concerned: its receiver sees its command fail, says so
in `failed`, and releases the messages to be handed to the same thread again. Revisit when Claude Code or pi tells the
board that a wake was shown.

## A run's start is not ordered against the other receivers of its process

A new run starts when its first receiver, the one armed by the event that says so, commits the session's run as
handed nothing.
Nothing orders that against the other receivers of the same session, so two narrow cases remain.

- **A prompt in a new process before its run has started.** A receiver armed by a prompt given with the process's
  start, as `claude --resume <id> "<prompt>"` gives one, runs alongside the SessionStart receiver. It can commit
  and make a wake before the SessionStart receiver starts the run. If that message's read is not
  recorded by then, the run is handed it a second time: at most twice per run. How Claude Code orders the two hooks
  has not been seen.
- **A receiver of the earlier process still running.** One that checked it owns the member just before the new run's
  receiver armed, and commits a wake just after the run started, leaves a hand-over the new run takes as its own. The message then waits for the session's next run or the member's next session. It needs the earlier
  process's receiver to be live at the moment a new process takes the session up.

Both close with an id for a run that every receiver of the run learns by itself, with nothing written first. Claude
Code's hook input carries none (its fields name the session, its transcript, the working folder, the prompt, the
permission mode, the agent and the effort, none of them the process). The receiver's parent process is the harness
only where a hook is a single command, so a run taken from it would make each receiver of a wrapped hook a run of
its own, and wake the session for every unread message on every prompt. Revisit if Claude Code
gives its hooks an id of the process, or if a message is seen handed twice to one run.

## On NATS, presence and a forwarder's liveness follow their writer's clock

A member's record holds the times its waiter and its turn last until, and a reader compares them with its own clock.
Members whose clocks disagree see each other present for longer or shorter by that difference. A forwarder's liveness
record is judged the same way, so a member whose clock runs ahead of the forwarder's can take a running forwarder for
none and have its post answered `queued: "no-forwarder"` though the forwarder delivers it. Revisit when members run on
machines whose clocks are not kept in step.

## A person's own Claude Code settings can give the receiver's hook a shorter timeout

The receiver renews itself just before its row's longest wait, which holds only where the hook's `timeout` is the
longest Claude Code holds and the receiver is given no `--timeout`. The document check refuses either in the hooks this
package's documents give, but a person who writes their own settings, or merges ours with theirs, can give a smaller
`timeout`. Claude Code then ends the receiver before it renews, and the idle session is deaf until it is next typed
to. Its member reads `deaf` once the receiver's lease has passed, and each sender gets the undeliverable fact, but
nothing tells the person at the session. Revisit if Claude Code tells a hook its `timeout`, so the receiver can renew within it, or if a
session is seen deaf this way.

## A wake Claude Code holds back leaves the session deaf until its next turn

A claude receiver wakes its session by exiting, with a wake of messages or the note that renews it, and only the turn
that wake starts arms the next receiver. Claude Code may hold a wake back, keeping its text for the next turn and
starting none, as it does after a quick run of hook wakes. No receiver is then armed until the person next types: the
member reads `deaf`, and each message to it gets its undeliverable fact and waits unread, none lost. The owner accepts
this, since a receiver has no way to arm its successor except through the session's turn; the wake interval spaces
the board's own wakes, without depending on how many Claude Code allows. Revisit if Claude Code gives a hook a way to arm again without a turn, or if a held
wake is seen in use.

## The wake interval follows the clock of the receiver that woke the session

A wake records the time its receiver's clock gave, and the next receiver counts the interval from it on its own
clock. A last wake later than the reader's now counts as now, so a writer whose clock runs ahead holds the next wake
back by one interval at most. A writer whose clock runs behind leaves a last wake in the past, and a reader with a
correct clock may then wake the session again inside the interval. It needs one member's sessions on machines whose
clocks disagree, which only a NATS board allows. Revisit with the presence entry above, when members run on
machines whose clocks are not kept in step.

## A committed wake whose messages were all read meanwhile still counts toward the interval

A receiver commits its wake, then leaves out each message whose read the board holds by then, since its session has
read it. Where that leaves nothing, the receiver wakes nothing, but the committed wake is the member's last, and the
next message waits up to one interval for it. The commit cannot wait for that question, because a read that lands
between the question and the commit would then be handed over again. The cost is one interval's delay, at most once
per such race. Revisit if wakes are seen held back this way.

## On NATS, a credential grows with each member it names, up to 1 MiB, and a long one costs the server

A member's credential carries its permissions, and a listing's permission names both the consumer and its filter, so
each filter a member lists costs one permission under each of its views. A member whose grants let it post to no one,
as a recorder's do, lists every filter the board's records are read from: the posts of each member it may read and
the facts about them. Its credential therefore grows by about 1.3 KiB for each member it may read. A server refuses a
credential over 1 MiB, which no setting changes, so the board asks an installation for a protocol line of 1 MiB
(`max_control_line`) and the issuer refuses a credential longer than 4 KiB under it (`too-large`). Measured by encoding
the credential the issuer mints for a reader of every other member: with ids of 14 characters such as `team/member-07` a
recorder reads at most 763 members, and with ids of 7 characters such as `a/b-007`, about 820; most of each permission is
the subject around the id, so shortening an id that is already short gains little. A member that may post lists fewer filters, and reads up to about
1,380 with the 14-character ids. Reading a member's inbox as well costs more than reading its posts: with the inbox and the
posts of every other member granted, a recorder with those ids holds 314 members.

A coordinator that may post to its agents and is granted their inboxes, measured the same way, holds at most:

| Ids of the coordinator and its agents | Agents, inbox and posts read | Agents, inbox alone read |
| --- | --- | --- |
| 28 and 47 characters | 369 | 579 |
| 9 and 15 characters | 490 | 765 |

Which of its agents the coordinator may post to adds nothing.

What is owed is what a long line and a long credential cost, measured on nats-server 2.15.3:

- Before login, whoever can reach the server can make it hold an unfinished line until its time to log in is up: 200 such
  clients took it from 20 MiB to about 500 MiB of memory with a line of 1 MiB, and to about 70 MiB with one of 64 KiB.
- Each connection costs the server about nine times its credential's length in memory, and each command makes one.
- Each listing costs the server time that grows with the credential: to make, ask about and remove one, 0.6 ms with a
  credential under 1 KiB, 4 ms with one of about 340 KiB and 10 ms with one of about 850 KiB. A recorder makes a listing
  for each filter in every pass, so one that reads hundreds of members takes seconds a pass: 763 is what fits, not what
  serves.

Listing under one consumer name rather than under each view would shrink the growth, at the cost of two recorders of one
member contending for that name; wildcarding the name would let a member take another's. Revisit with grants by prefix or
group, when a reader's permissions can name a group of senders in one filter: the credential shortens, and the line can
come down with it.

## On NATS, a watching recorder makes and removes consumers every interval, even when nothing changed

Each pass of a recorder lists every filter of its grants from where its view got to, and on NATS each listing is a
consumer made, read and removed: about 2(N+1) consumers a pass for a recorder reading N members, every `--watch`
interval, whether or not the board changed. Each listing also brings the last record it gave again, whole, by which the
board knows it still holds what was read, so an idle pass fetches one record a filter, whatever its size: with the inboxes of 36 members
granted and last messages of about 100 KiB, 3.6 MiB a pass. The length of a credential, above, bounds N at hundreds of members, which
bounds little: each of those consumers costs the server milliseconds with a credential that long, so such a recorder
takes seconds a pass. Revisit if a server's load from recorders is seen, or when recording hundreds of members;
following the filters with one long-lived consumer each, as the listener does, would make an idle pass free.

## On NATS, counting a member's waiting messages costs two requests per unread entry

When a receiver wakes a session it says how many more messages wait, and on NATS that count asks the server about
each of the member's unread entries not handed to the run, whether its message was read and whether it was returned,
the two asked together, with no time bound, and the same about each post the server has not copied among the entries yet. Entries whose read or return the board holds
are counted out but not removed, so until looks drain them the count's cost grows with that backlog. A look itself is
bounded by its deadline and removes what it passes, so the backlog shrinks with each wait, and the count runs once
per wake. Revisit if a wake is seen to lag on a member with a large backlog; the count could stop at the frame's
bound, or be given by the same walk that finds the messages.

## On NATS, many messages undeliverable at once hold up the next decisions

A pass writes the undeliverable fact of every message that is due, one after another, each costing several round trips and
the publishing of its thread. Posts and reads made meanwhile wait for the next pass; nothing is lost, and the forwarder
reports its progress and keeps its lease throughout. Measured: 100 due at once with 10 ms each way held a post for 11.5 s.
They come due together only where many were posted together to members nobody runs, or after no forwarder ran for longer
than the bound. A forwarder that starts reads the unread entries one by one as well: with 300 and the same link, a post
waited about 16 s once. Revisit if posts are seen to wait behind either: returning a retired member's messages is bounded a
pass, and writes them side by side, and this step could do the same.

## On NATS, waiting for a follow to catch up has no overall deadline

When a look or listing follows a member's entries, it first waits until the server has nothing more pending for the
follow. Each poll in that wait is bounded and a closed connection ends it, but the wait as a whole is not, so a
server that kept reporting pending entries without delivering them would hold a look past its deadline. It has not
been seen. Revisit if a look is seen to overrun with a live connection; bounding it needs a rule for what counts as
progress, and touches the receiver's unread path.

A listing, as `board posts`, a recorder's read of the records and the reads of a member's wake record make it,
likewise waits without limit for a free view name while every one of the member's is held. A name is held no longer
than the operation that made it, or until the server lapses one whose maker went away, so the wait
ends unless the member keeps every view busy at once. Revisit if a listing is seen to wait with its member's other
operations finished.

## A trace receiver always slower than the send lease never gets past its first batch

The recorder gives up one send of spans to the trace receiver after the `send` lease, 10 seconds unless the
configuration sets another, and sends the same batch again at the next pass. A receiver that always takes longer than
the lease is sent the same spans for ever and receives none that are new. Nothing the board holds is lost: the view
keeps every span until a send succeeds, and the board is the record. The owner accepts this, since the receiver is
outside the board's guarantee, and the lease is a setting a person with a slow receiver can raise. Revisit if a
receiver is seen stuck this way: sends would then run on a loop of their own beside the passes, with no lease on a
send, or the batch would halve after each lapse.

## A started command's watcher killed with SIGKILL leaves the command running

Every process a test starts is killed by a watcher, a shell beside it, once the test's file has ended, however it
ended. The watcher ignores SIGHUP, SIGINT, SIGTERM and SIGQUIT, so a terminal that hangs up or interrupts the test's
process group, or a SIGTERM to it, ends the file and leaves the watcher to kill the command. A watcher killed with
SIGKILL before the file ends leaves its command to run on, and macOS has no signal that tells a process its parent
has died, which would let the command end by itself. No case knows a watcher's process id, so only a SIGKILL to a
whole process group, or to every shell by name, reaches one. Revisit if a runner or a tool is seen to kill a test's
process group with SIGKILL, or on a system that gives a process a parent-death signal, where the command could be
started with one.

## A started command's watcher may signal a process id given to another process

Once its lifeline closes without the test's word that the command ended, a watcher kills the command's process id
only while `ps` shows the watcher's parent is still that command, so a command that has ended, whose id the system may
have given to another process, is not signalled. Where `ps` cannot be run, the watcher kills the id regardless, so a
command never outlives its file for want of `ps`; it then signals a reused id only where the test's process ended in
the instant between the command's exit and the test's word, and the id was given out again in that instant. The same
holds where `ps` runs and the command exits by itself between that check and the kill. No test
pins the check: it shows only once the system reuses an id, which no case can bring about. Revisit if a test is seen
to end an unrelated process, or on a system without `ps` where tests run.

## That the record's reads and writes never use node:sqlite's own busy wait is not pinned by a test

The board waits for a held record on its clock, and every connection to a SQLite file opens with the library's own
busy wait set to nothing, so a wait never runs on a clock the tests cannot move. A connection opened without that
setting would wait on the library's clock instead, and no case fails for it: a case that holds the record meets the
board's own wait first. Revisit if a connection is opened anywhere without the setting, or when a case can tell the
library's wait from the board's.

## A lease or watchdog setting given to a library as a `timeout` option is not caught by the clock rules

The lint rules that close the sources of time in the code and the tests refuse a read of `timeout`, a timer, a clock
and the other ways to learn or wait out a time, but not an object property `timeout` handed to a library, which is how
a request's wait or a connection's limit is given to the NATS client. A lease or a watchdog length passed that way
makes the library wait on its own clock, which the virtual clock cannot move, and nothing refuses it. The NATS requests
do it, as they are meant to. Revisit if a wait on the library's clock is seen where the board's
should be: the rule would then name each library call that takes a `timeout` and allow the few that are meant to.

## An agy wake committed just before its receiver alone is killed waits for the member's next run

A receiver commits a wake before it prints it. One killed between the two while its agy process lives on leaves the
message handed to that run without its text ever reaching the conversation, and no later receiver of the run hands it
again. The message stays unread, its sender gets its undeliverable fact, and it reaches the conversation's next run, in
another agy process, or the member's next session. The window is the time between a commit and an exit, milliseconds,
and it takes something that kills the receiver and not agy. Where agy ends in that moment too, its next process is a
new run and is handed the message. Revisit if agy tells a hook what its background command printed: the hand-over could
then be confirmed from what reached the conversation.

## A member's record orders a turn's events by their writers' clocks

Each event of a turn is written by a process of its own, a harness's hook, and Claude Code runs the hook that records
a turn's start, the receiver, with `asyncRewake`, beside the turn's later hooks (`HARNESSES.md`, under Claude Code).
Codex, agy and pi were each seen to run a turn's hooks, or an extension's handlers, one after another. Each event is
stamped with when the process its harness started for the hook began, as the host gives it, so hooks started in order
are ordered however long each takes to open the board. macOS gives that start to the microsecond. Linux gives it in
ticks of 10 ms since the boot, added to the boot time the kernel keeps, which is the same for every process on the host,
so two hooks started within one tick tie, and of two tied events the one written last wins. The kernel gives the boot
time in whole seconds, so every Linux stamp on a host reads the same amount, under a second, earlier than it happened.
So the record leaves out an event of a turn stamped earlier than the last one it took, and
a late event does not undo a newer one. Every other event is ordered by the record itself. Where the host's clock
steps back, a turn's events stamped within the step are left out until the clock passes the last one again. A turn's
start left out reads as listening until the turn's next event after the step. A turn's end left out has no later event
to repair it, so the member reads working until its next turn or until the turn's claim lapses, ten minutes by
default. Writers on hosts whose clocks disagree would be reordered the same way, by the size of the disagreement.
Revisit when Claude Code's door records a turn's start from a hook that runs before the turn's later hooks, which
would let these events be ordered by the record too, as every other harness's could be, when a harness gives its hooks
something that orders a session's events, or when a member is seen reading working after its turn ended because of a
clock step.

## Failed looks at a live agy process can leave its session deaf until the next prompt

An agy receiver names the process that holds its run, and one that cannot read it ends without arming. That is right
where agy is ending. Where agy lives and the read failed once, as a `ps` that could not run on a loaded machine, the
receiver does not try again. agy's agent is asked for the next one once with nothing typed, at the end of the turn that tells it of that
receiver's end, where the request had been made as the session started or at a model call. Where a turn's end had made it, or the second
receiver ends so too, it is asked only once its user has prompted it. The member reads `deaf` meanwhile and each sender gets the undeliverable fact; agy's user is not told. It is unlikely, as the read is of
the receiver's own parent, run by the same user, and was not seen to fail while agy lived. Revisit when an agy receiver
is seen to end `harness-process-unknown` beside a living agy: the read would then be tried again, within a bound, for as
long as its session has not ended.

## Two agy processes that wake one conversation can hand one of them a message twice

An agy run is the process that holds the conversation, and a member's wake record keeps one holder for each. Where a
receiver of another process hands the conversation a message after this process's receiver did, the record is the other
process's from then on, and this one's next wake starts its run anew, handed again what it has not read. It takes two
live agy processes on one conversation, or a receiver of a killed process that wakes it after its successor has. The
cost is a repeated wake, never a lost one. Revisit when one conversation is seen open in two agy processes in real use:
the record would then keep a run for each process.

## A late turn event of an ended process hides its successor's turn until the next event

A member's record holds one turn claim, with the harness process that made it. Where a hook of a process that was
killed lands after its successor has started a turn, and is stamped later than that start, it replaces the claim, and
the member reads `listening` while it works, or `deaf` where no receiver is armed, until the successor's next turn
event. A message posted in that time can
get its undeliverable fact early, and is read all the same. It takes a hook that outlives its harness and starts after
the successor's turn did, so it is unlikely, and any event of the running turn repairs it. Revisit when a member is
seen reading `listening` or `deaf` in the middle of a turn.

## A receiver's waits are counted on the wall clock

A receiver decides when to renew its lease, when to look again and when to stop from times on the machine's clock, so
a clock that steps back lengthens each wait by the size of the step. Seen on both boards with a lease of 6 s and the
clock an hour back: the receiver did not renew in 9 s, and once killed outright, its member still read listening more
than a lease later. Asked to stop by SIGTERM after a step of 0, 5 and 30 s, it ended after 24 ms, 5.5 s and 30.0 s on
the local board, and 0.5, 5.0 and 30.0 s on a NATS board. Once written, its end is right. It goes away where
durations are counted on elapsed time, which no step moves, and the wall clock only stamps what is recorded: the
clock every part is given would offer both, and every wait with a deadline would use the first. Revisit when a member
is seen reading present long after its receiver was killed, when a receiver is seen slow to stop, or when members run
on machines whose clocks step by more than a presence lease.

## On a cluster of NATS servers, revocations made one after another may meet a server that lags

Revocations take turns, and each reads the account from whichever server answers first. On one server the read shows
every revocation before it. On a cluster, a server that has not yet taken the last one could answer, and the revised
account would then lack it, though the earlier run answered `revoked`. This was reasoned from how the servers share
accounts and not seen. A turn can also pass too early there: a run takes the one before it for ended when that run's
server does not answer, and a server cut off from the others does not answer while it still runs. This too was
reasoned and not seen. A tool other than `board revoke` that replaces the account takes no turn and can undo a
revocation in the same way. Revisit when a board runs on a cluster: a run could pass on the issue time of the account
it wrote, and the next wait until the account it reads is no older. A recorder has a like want there, reasoned and not
seen: asked by a server more than a second behind the one that gave its position, the board refuses its view as read
before an older copy was put back, though the view is sound.

## On a host that gives no process start times, a harness's late end is taken for its successor's

A host that cannot read a process's start time records no harness process for a receiver, and ends it by an
end that names none. A late end of the old process that arrives after the same session was resumed on such a host
cannot be told from the new one's, so the member reads offline until its receiver arms again. Revisit when a member
is seen reading offline after such a resume, or when every supported platform reads a process's start time.

## Where a path watcher starts the forwarder, a request or a grants change written in its last instant waits for the next one

On a board whose members run as several operating-system users, the README starts the owner's forwarder with a
watcher on each member's outbox, a systemd path unit or a launchd job. A watcher does not start a job that is running,
and launchd drops an event that arrives while its job runs: seen on macOS, a file written 2 seconds into a
6-second run of a watching job started nothing when the run ended, and only a file written after it did. A forwarder that ends its idle spell therefore releases its
lease and looks at the outboxes and the grants tables once more, claiming again where it finds a request or a member
retired whose messages it has not returned. A request written between that last
look and the process's exit is not seen: the member's post is answered `queued: "no-forwarder"` and waits for the next
request written to a watched outbox. A table changed in that window to retire a
member is not seen either: the member's unread messages are returned once a forwarder next runs. The window is the time
between a look and an exit, not measured but expected to be short, once per idle spell of a forwarder, and only where a
member posts or a table is changed in it. Revisit if a post or a return is seen waiting for it, or if a watcher
that checks again once its job has ended becomes available on either platform: the job would then be started again for
the change it missed.

## A launchd watcher does not see a member's outbox made after it was loaded

launchd watches only the paths that exist when a job is loaded, so on macOS a member whose outbox did not exist then is
not watched: a request it writes starts nothing until another watched outbox is written to, and its post is answered
`queued: "no-forwarder"` meanwhile. Seen on macOS: a job loaded before any outbox existed ran no forwarder for two
requests written into a newly made outbox, and ran one after it was loaded again. The README tells the owner to load the
job again after a new member's first command. A member cannot have its outbox made for it, since its outbox must be its
own user's. Likely to matter on every board that adds a member after setup. Revisit if launchd gains a watch on a path
that does not exist yet, or by watching a folder every member's first command changes, should the board gain one.

## A NATS server's permission refusal tells a member to have its credential issued again, whatever the cause

When the board's server refuses a request because the member's credential does not permit it, the NATS client answers
`not-granted` with one fixed reason: the installation issues the credential again with `board issue`. That fits a
credential issued under older grants. It does not fit a request the grants never allow, such as a member that may post
asking for the board's records; there the adapter's own refusal names the rule, and a new credential changes nothing.
A member only meets the server's wording where the adapter's check is missing, so it is unlikely to be seen.
Revisit if a refusal is reported that sent someone to `board issue` for a request their grants forbid: the client
would then answer with the rule the server applied, or the adapter's check would be made the only door to it.

## A Codex hook ended at its timeout is shown on a stand-in alone

Codex kills a hook at its timeout, and a receiver the hook started apart from itself outlives that and tells its
session why it could not arm. One case holds this, on a process that runs the hook and kills it as Codex was observed
to, and on a `codex` command that records what it was given (`test/support/places/codex-hooks.mjs`, `codex-calls.mjs`),
so a Codex that ended its hooks another way would pass it. Codex's flow does not reach the timeout: a real case needs
Codex installed with a hook of a short timeout, which the harness fixture cannot be given, and a pause that only the
receiver loads, since one given through the environment stops every command of the session. What rests on it is that a
session learns why it cannot be woken; its senders are told either way. Revisit when Codex is seen to end a hook
otherwise, or when the fixture takes an installation of the case's own for another reason.

## The cases of the hook commands rest on the step's own time limit

A hook's command gives up on the board after 5 s, `STEP_WAIT_MS`, a constant no configuration sets. The one case that runs each such
command across its real boundary, for `board-read`, `board-state`, `board-turn` and `board-agy-hook`, reads a command that gave up
as a failure, so it fails where a sound board takes longer than that to answer. The slowest answer measured took 1.2 s, on a machine under load,
and the full gate passed at a load average of 136 on 16 cores. Closing it takes a way to hand the command its limit, which only a test would use.
Revisit if one of them fails that way.

## No gate checks the paths the probes under `probes/` run

The probes are run by hand, never by a gate, so a test fixture a probe runs by its path can be moved or removed with
every gate green, and the probe fails only when someone next runs it. The release probe runs a fixture under `test/`
by its path. Likely to matter at a release, not before. Revisit if a probe is found broken that way: `check:docs` or
a lint rule could resolve every path a probe names.

## A watching forwarder repeats its line where one cause is worded two ways

A forwarder with `--watch` says why it cannot reach its board whenever the reason changes, and compares reasons by their
text. One server that is down can be worded two ways, `read ECONNRESET` as the connection goes and `connect ECONNRESET`
with an address as it is made again, so a reader sees a second line for the same cause. It costs a line, never a missed
one. Revisit if such lines crowd out others in a forwarder's output: the reason would then carry a kind to compare by.

## On NATS, an endless listen does not say that the server refuses every pull

A pull the server ends with a status hands over no message, whichever status it is, and a listen with no `--timeout`
looks again at its pace. A status that refused every pull for good would leave such a listen waiting with nothing said.
No such status is known for the listener the board makes: the ones seen pass once the listener is stated again or its
waiting pulls end. Revisit if a listen is found waiting while its server refuses each pull: a status that cannot pass
would then be the listen's refusal.

## The cases of a damaged record vary one rule in integration tests

`TESTING.md` has a rule's variations proven by unit cases. Which numbers and texts of a local board's record count as
damaged is decided in SQL, where the record is read, and a unit file may not open a database, so
`local-damaged-record.integration.mjs` holds a case for each kind of damage, each with a board and a forwarder of its
own. They are right and slow: about 70 s alone, and the longest file of the gate. Revisit when the gate's length
matters, or when the rule is needed outside SQL: it would then be a function over a row's values.

## Nothing checks that TESTING.md lists every test fixture

TESTING.md says its fixture tables list each fixture under `test/support/`, and reviews found new fixtures missing from
them twice. The rows were added each time, but nothing compares the tables with the folder, so the next new fixture can
be missed the same way. A reader then looks for a fixture by its row and does not find it; no test or behaviour is
affected. A check in `check:docs` that each file under `test/support/` has a row would close it; it is new tooling,
which the owner decides. Revisit if a missing row is found a third time, or when `check:docs` is next extended.

## A message whose recipient or delivery cannot be read gets no undeliverable fact

The forwarder decides a message's undeliverable fact from its recipient and the moment of its delivered fact, never
its post's text, so a post whose text is damaged gets its fact as any other. Where the record cannot say who the
message is to, or its delivered fact cannot be read, the forwarder says so in its output once and writes no fact, and
the sender's `board facts` shows the message delivered, or refuses its facts, without an outcome. Each takes damage
to the board's record in the few fields every other answer about the message also needs, so it is unlikely, and the
damage is told the same way the board tells every other. Revisit when such damage is seen on a working board: the
delivery would then be read from what the record keeps of the post's commit, and a message whose recipient cannot be
read would be answered to its sender by its own outcome rather than left followed.

## A Claude Code receiver stopped on /exit may not record its waiter's end

A receiver asked to stop watches its harness process for the `harnessEnd` lease, a second, before it records its waiter
ended, and Claude Code kills its `asyncRewake` hook about 1.4 seconds after signalling it on `/exit`. Where the kill
comes first, the waiter's end is not recorded. The member still reads offline: `SessionEnd` records the process's end
through the plugin's state door, and a later arming of the member retires the old waiter. Revisit where a Claude Code
release kills its hooks sooner, or where a reader acts on a waiter's end itself: the receiver would then skip the watch
where its row names an end event the door records.

## A wrapper shell already orphaned when a door first reads it names the system's first process as the harness

A door looks past the wrapper shells above it to find its harness process. Where the harness ended within milliseconds of
starting the hook, its wrapper has already been handed to the system's first process, init or launchd, which the door
then records as the harness. That process never ends, so the member reads listening or deaf, never offline: the safe
side, and unlikely. Revisit where a harness is seen to leave a member listening after it died at a hook's start, or
where a harness names its own process to its hooks: the door would then take the harness from that name on every path,
with a wrapper or without one, rather than judging the no-wrapper path by its parent and the other by the identity it
found above the wrapper.

## The flows that run a real harness run on macOS only

Each harness's flow starts the real program inside the macOS sandbox, which keeps it from the reader's own home and from
every host but this one. Linux has no such command by default, so there every harness is left out and the run says why.
A fault that only a harness on Linux shows is therefore not seen by the gate; the doors' own integration cases do run
there. Revisit where the board is used on Linux with one of these harnesses, or where macOS drops `sandbox-exec`, which
Apple calls deprecated: a second row would then start the harness in a namespace with no network and a read-only home.

## Codex runs no queued message after an interrupted turn until its user's next prompt

Codex hands a message over by queueing it on the session's thread. After a turn is interrupted with Escape or Ctrl-C,
Codex leaves its queue alone until its user types, whatever is queued meanwhile, while a Claude Code or pi session is
woken by the next message. The member reads `listening`, since its receiver runs and its turn is over, and a message
handed to it gets its undeliverable fact after the bound, so no message ends in silence. Codex's `queue --resume`
answers that it needs its daemon to resume a thread, and a session run by the daemon hides its end from the board. A turn that Codex
ends on a model error runs no hook at all, so its member reads `working` until its next turn or the turn lease; a
message posted then is still run. Revisit when Codex runs its queue after an interrupt, resumes a thread without a
daemon, or runs a hook where a turn fails: the row then offers what the others do, and the flow's cases for it run.

## A forwarder refused as another claims the board can replace the winner's output file

A forwarder that is refused the board for a reason of its own, such as a folder it may not write, keeps its output as
`forwarder.log`, so that its refusal is told. It first looks whether another forwarder's lease is live, and then
renames its file. A forwarder that claims the board in the few milliseconds between has its own output file replaced:
it goes on forwarding, and its output has no name in the folder for as long as it runs, which on a busy board can be
days. No message is lost or held up, and no command tells the refusal while the winner's lease is live. What is lost is
what a person would read of that run, the faults it met and the grants it refused among it. It takes two starts at
once of which one is refused for its own reason, as where two versions of the board's command are used on one board
during an upgrade. Revisit where a run's output is found missing: the winner would then keep a link to its output and put it
back when it renews its lease.

## agy tells the board nothing when its user stops a turn

agy runs no hook on Escape, not even the one its turns end with. Its member reads `working` until the turn lease has
passed since the turn's last event, then `deaf`, and no receiver runs until the user's next prompt. A message posted
meanwhile gets its undeliverable fact one undeliverable lease after that, about 15 minutes at the defaults, so it does
not end in silence, only late. Where a tool ran, agy marks its step `CANCELED` in the conversation's steps at once;
where the model was answering it leaves no sign. Rejected: watching the steps, which needs a process or a poll and
covers the first case alone; and a shorter turn lease for agy, under which a long answer would read as `deaf` and its
sender be told that a message failed which is read later. Revisit when agy runs a hook as a turn is stopped: its row
then maps it, as Codex's maps `Interrupt`.

## A live reader that does not read holds a command at its end

A command that has written more than its output pipe takes waits at its end until the reader reads or ends. A reader
that has ended releases it at once. It is unlikely: a command writes one line for its outcome, and a harness reads or
closes what a receiver hands over. Revisit where a command is seen waiting at its end beside a live harness, or once a
command writes more than a pipe holds.

## A hand-over command that never ends holds its receiver until it is killed

A receiver that hands a message over by running its harness's own command, as Codex's does with `codex queue`, waits
for that command to end, and a stop signal does not reach the command. One that never ends therefore holds its
receiver through every hangup, interrupt and termination signal, until the receiver is killed outright. It is unlikely: every hand-over command measured ends by
itself. Ending the command at the stop is not free either, since a message it was handing over may or may not have
reached the session. Revisit where a receiver is found waiting on such a command.

## agy ends the board's receiver with itself, so an ordinary exit leaves no end

agy runs no hook as it exits. On `/exit` or a closed window it first kills its background commands, with every process
they started, one in a session of its own included, and with no signal they could act on. The receiver is one of them,
so nothing of the board's is left to record the end. An agy process killed outright while its receiver waits does leave
an end, since the receiver then gets a hangup it can act on. Without one, the member reads `offline` where its process
can be looked up, on its own machine, and elsewhere `deaf` once the leases of its receiver and its turn have passed.
Each sender still gets the undeliverable fact, within about 15 minutes at the defaults. It happens at every ordinary
end of an agy session, and matters only on a board whose members are on several machines. Rejected: a watcher that
detaches itself from agy's process tree, which does survive agy, but is a second process for each session and one that
must itself be found and ended, for agy alone. Revisit when agy runs a hook as it exits or gives its background
commands a signal they can catch, or when members on several machines are seen waiting on this.

## A session killed between a hand-over and its next receiver leaves no end

A receiver of Claude Code or pi hands a wake over by exiting, and the next one is armed as the wake enters the
conversation: at once when idle, and otherwise once the running tool returns (Claude Code) or the agent's loop ends
(pi). For that time no process of the board watches the harness. An ordinary exit runs an end event, so only a process
killed outright then leaves no end, and its member reads `offline` on its own machine and `deaf` elsewhere, after
`working` for as long as the lease of a turn it had started lasts. No message is silent for it, only later in getting
its undeliverable fact. It is unlikely. Rejected: a watcher that outlives the receiver, a second process per session.
Revisit when members on several machines are seen waiting on it.

## agy and Codex give the board no way into a session before its first prompt

Codex runs its `SessionStart` hooks at a session's first prompt, and agy lets only its agent start a receiver, which it
asks to do in the first turn (`SessionStart` on launch with `-i` or first prompt, `PreInvocation` on resume, with
turn-end send-back as fallback). A bare session started and left alone therefore has no receiver, and its member reads as it did before
the session: `deaf`, or `offline` after an earlier session's end. No message is silent for it, since each gets its
undeliverable fact and is read once the session is in reach. It is likely wherever a session is opened to wait for work
and given nothing to begin with. Typing a prompt for the user is not the board's to do. Revisit when either harness runs
a hook, or takes a message from outside, as a session starts.

## Claude Code and Codex are recorded as having read a message a moment before their model is asked

Both doors write a message's read on the harness's prompt event, which comes before the request that shows the model the
message. A harness killed between the two leaves a message recorded read that no model was asked about: it stands in the
conversation, and the session that takes it up acts on it only at its next prompt. It is unlikely, as the moment is the
time a harness takes from its prompt hook to its request, and a session ended by its user in the ordinary way was seen
to leave the message unread for the next. Closing it takes an event of either harness that comes with the model's
answer and names what the model was shown. Revisit when one offers it.

## `board listen` can print a message already read or replied to

`board listen` gives a member each message no listen has given it before, by an acknowledgement of its own, and does not
ask whether the message was read or answered. A member that listens beside a harness session, or replies to a message it
found with `board posts`, can therefore be printed one it has already dealt with, once. Nothing recorded changes by it.
It is likely only where one member uses both ways of receiving. Revisit when a member is seen acting twice on one
message: a listen would then pass over what is read.

## A refusal no test meets can be missing from a command's help

Each command's help names the refusals it can answer, written beside the command and not where each is thrown. A test
that runs a command and is refused with a code its help does not name fails, so an omission shows once any case meets
it. A code that no case meets, or that only a command a test starts in the background meets, can be missing unseen. The
refusal itself still says why, so its reader loses only the forewarning. Revisit when a command is found refusing with a
code its help does not name.

## Some unit fixtures stand in for the package's own store

`forwarder-run.mjs`'s `doorOf` and `submission-door.mjs`'s `doorAnswering` answer as the board's store does, so the
units of a forwarder's run and of a request's submission can be driven on a virtual clock. `receiver/kept-reads.mjs`'s
`keptHeld` answers as the folder of kept reads does, for the units of the read door, the receive door and agy's hooks, and
`undeliverable-pass.test.mjs`'s `boardOfMessages` as the store an undeliverable pass reads.
`read-door.test.mjs`'s `boardRefusing` answers or refuses each read in a board's place. `TESTING.md` allows no
stand-in for a part the package owns, since one can agree with a wrong idea of the store. The port suite and the door
files run the same paths on each real board and folder, which bounds that. It is unlikely to matter. Revisit when a
fixture is found answering as no board does: the unit would then be steps that ask for values, as the receiver's walk
and the read step are.

## A read the board never answers is let go in the end

A read a session's model was shown is kept on the machine where it was shown, before anything waits on the board, and
asked for again by a later read step of the same member there: a door's, or that member's receiver's once it is armed
and after each renewal of its lease. Where no such step reaches the board within its
`keptReadsFor`, a year where the configuration sets none, as for a member that never
runs there again or a board out of reach all that time, the read is let go by the next read step of any member of the
board there, after that step's own asks, and its sender's undeliverable fact says no session was in reach to read the
message, though a model read it. A read neither kept nor answered is lost, and so, on Claude Code and Codex, whose
prompt no later event shows again, is one whose step fails before it reads what was shown, as where the configuration
cannot be read. The session's user is told, but for agy's. Revisit when something that outlives a member's sessions on a
machine, such as the local forwarder or a door of its own, can carry a kept read to the board.

## A user is told a read was lost where the board recorded it and only its copy could not be kept

A read a model was shown is kept on its machine before the board is asked for it. Where keeping it fails, as with a full
disk or a state folder the user may not write, and the board then records the read, the user is still told that the read
"was not written and could not be kept on this machine". Seen by running a Codex read with a file in the state folder's
place. The read is held, so nothing is lost but the user's trust in the sentence, each time a message is shown while the
folder cannot be written. Likely only on such a machine. What would close it: the read step says which of the shown reads
were neither answered nor kept, and a loss is told for those alone. To be closed before or with the entry below, whose
fix hides it.

## No flow of a real harness shows a read being kept

The flows that run a real harness confine it to its own folder and the board's, and the state folder is neither, so every
read a door there tries to keep fails, in runs that pass. The flows wait for what the board records, which it does
without the copy. That a read is kept, and asked for again after the board was out of reach, is held by unit cases and by
the doors' own files, but not against a real session, which `CLAUDE.md` asks of every guarantee. The note of a turn begun
is kept in the same folder and is not shown there either. A door that could no longer keep a read would pass every flow.
What would close it: the flows give the harness the state folder, which was tried with pi and Claude Code and passes, and
assert that no door told its user of a read it could not keep.

## pi can both run a wake and put it back into the editor

Where pi's model answers just as Escape is pressed, pi 1.11.0 both enters a queued wake into the conversation and puts
its text into the editor. The board records one read and does not hand the message again, as it entered the
conversation, but a user who sends what the editor holds shows it to the model a second time. Only pi can keep a
message it has run out of the editor; taking it out from the board's extension would mean editing what the user is
typing. The owner has accepted this. Revisit when a pi release no longer does both.

## A lost answer to a release can hand a pi session one message twice

A message pi took back into its editor is released from its session's run once the user's next turn ends, and pi's
extension lets its id go when the board answers that it did. Where the release lands and its answer is lost, as where
the wait for the board ends just then, the id is asked for again at the next such end. If the run's receiver has
handed the message over by then and the extension has not yet heard of it, that second release has the run handed the
message twice. A whole turn of the user's would have to end within the milliseconds between the two, so it is very
unlikely, and the message is still read. Revisit if it is ever seen: a release would then name the hand-over it takes
back, and the board would refuse one made since.

## Two machines that share one machine id are one host to the board

A process is recorded with its host, named by the machine's own id. Copies of a Linux image shipped with a filled-in
`/etc/machine-id` share one, so a process recorded on one reads as gone to a reader on the other: a living member there
reads `offline`, and its senders may be told a message was undeliverable while it could still read it. systemd's rule is
that an image ships the file empty, so it is unlikely. A machine whose id cannot be read at a use gives that process no
identity until a later use reads it, and never a second name. Revisit if the board is run on cloned machines that keep
their image's id: name the host by an id each machine makes for itself at its first boot.

## A forwarder that starts looks once at every message still unread

A forwarder keeps the messages it follows for an undeliverable fact only in memory, so each start reads the facts of
every unread message once, those that already have their fact included. The cost grows with messages to members who never
return, and shows only in a forwarder's first pass. Revisit when unread messages grow into the thousands: keep with the
lease the first position whose message has no outcome, and start there.

## An agy agent that gives its receiver a longer wait than it was told can be shown a message twice

agy shows its model what a command printed within the wait its call gave, and all of it again once the command ends. The
board tells the agent to give the least wait, 500 ms, and its receiver hands nothing over in its first second. An agent
that gives a longer wait all the same is shown a message twice where the receiver prints just before that wait is over
and ends just after, about a millisecond apart. The board hands the message over once, and nothing is lost. The receiver
is not told the wait it was given. The owner has accepted this. Revisit when agy tells a command its wait, or when such a
call is seen in real use.

## An agy conversation can still show a message the board has handed to another

A message handed to one conversation of an agy process goes to another once the first has left (`hasLeft`). agy says when one is
gone, and when no turn runs in one, but not whether it will still show the message: after Escape, agy may hold the notice of the
receiver's end, the message in it, and show it in the turn its user's next prompt begins. The board cannot take it back from agy. Waiting for that
prompt instead would leave the message unread for as long as the user stays away, while the member reads `listening` in
another conversation. A `/btw` is in no list agy keeps, so one whose turn on a message outlasts the turn lease is taken to
have left as well. Revisit when agy runs a hook as a turn is stopped, or lists the conversation of a `/btw`.

## What the board knows of agy's other conversations rests on files agy does not document

Which conversation serves the member turns on agy's folder for each conversation and on the status in its list
(`conversation_summaries.db`), found through `ANTIGRAVITY_APP_DATA_DIR` (`agySays`). agy documents none of them, and a version
that moved or renamed them would tell the board nothing. A conversation then counts as having left a turn lease after its
receiver ended, so the member waits longer and loses nothing. A folder found missing counts only where the asking
receiver's own conversation has one in the same place. Each look at the list copies the database, since agy was seen to crash
while another process opened it: about 20 ms of processor time for a list of 5 MB and 140 ms for one of 50 MB, once per third of
a presence lease and only while a conversation's turn outlasts that lease. Revisit when agy tells a program of its
own which conversations it holds.

## A sender can be told too early of a message in a long turn of an agy conversation its user has left

The member's record holds the turn of the conversation that serves, and nothing of another's. A message handed to one agy
conversation, whose user then goes on in another, gets its undeliverable fact a turn lease and an undeliverable lease after the
hand-over (`lastInReach`), 15 minutes at the defaults, also where the turn is at work and has not come to the message yet. With
one conversation, each tool call would renew the turn's claim and hold the fact back. The read is recorded once it comes, and
stands beside the fact. Rejected: a turn claim for each conversation in the wake record, a write per tool call for a case that
takes a turn of a quarter of an hour in a conversation its user has left. Revisit when that is seen in real use.

## agy drops a message handed over while it ends a failed turn

agy shows its model what a background command printed once the command ends. Where that falls while the `Stop` hook of a turn
that failed on a model error still runs, and the hook lets the turn end, agy holds the message back until its user's next
prompt. Seen on agy 1.6.4 with the hook held open for 9 s. What counts is the time from the hook's write of the turn's end, which it
decides from, to the hook's end. Only its decision stands between them, so the moment is a small part of the hook's time, and the member
reads `deaf` afterwards, so its senders are told. A second look for messages as the hook ends would only shorten the moment. Closing it takes a mark that a turn is ending, which receivers wait on, and something to clear the mark once
agy is idle, where agy runs no hook. Revisit when agy runs one there, or if a session is seen deaf this way.

## An agy conversation can be left without a receiver where another conversation's took its place unseen

agy's hooks tell that a receiver they asked for has attached from the member's record, which holds one receiver, the last to
attach. Where a conversation's model call failed, the receiver it was then asked for attached, and another conversation's took the
record before a hook of the first looked, the first never learns that its own attached. If that one then ends handing nothing over,
its agent is not asked again until its user's next prompt. The other conversation's receiver serves the member meanwhile, so messages are
read. Where that conversation is closed, the member reads `deaf`, and senders are told. It takes a failed call, another conversation's turn within about a
third of a second, and a receiver that ends with no message. It was made by hand in a simulation, and met in none of 9000 seeded runs with two conversations at work.
Rejected: asking again for each receiver that was started, since where every start fails that asks without end. Revisit if a conversation is seen left so, or
if a receiver comes to keep its attaching where only its own conversation writes.

## Every conversation of an agy process keeps a receiver of its own

agy runs no hook as a conversation is dismissed, deleted or left, and begins a turn in a conversation whose background command
ends. So a receiver whose conversation does not serve the member stands by rather than ends, or no other conversation could
take over, and each is a process of its own, as agy's agent starts it. Nothing bounds their number but the conversations the
user opens. One standing by takes 80 to 100 MB, and looks at two of the member's records every 2 seconds: about 0.2
seconds of processor time a minute, and on NATS 3 requests a second, as each read makes, asks after and removes a consumer.
Rejected: one receiver for them all, since it would belong to one conversation, and end with it. Revisit when agy
wakes a conversation from outside, or runs a hook as one is left.

## A waiting receiver takes the memory of a whole Node process

A receiver is a Node program, one process for each session that listens, and it does little but wait. One waiting on agy, measured on
macOS with Node 24, holds 41 MB of its own and shows as 85 MB with the Node code that every Node process shares. An idle Node process holds
11 MB and shows as 39 MB, so about 30 MB of a receiver is what it loads and keeps, and the rest is Node's floor. The cost grows with
the sessions open on a machine, and most with agy, where each open conversation has one. The owner wants the receiver implemented again in
a language that costs less to keep waiting. What that has to settle: the receiver shares the board's rules, its records' forms and both boards'
clients with the commands, and a second copy of them in another language would drift. So the part that waits is the candidate for the
small program, with the commands run for what a wake needs. Measure first what a receiver that loads less saves. Revisit when many
sessions share a machine, or when the receiver is next changed at large.

## agy shows its user nothing a hook prints

Every harness's door tells why the board refused it, or why a read was not written, by the harness's own means. agy 1.6.3
has none: neither a hook's `systemMessage` nor its standard error with exit 1 appeared in a real session's window. It
shows only its model a background command's output and the `Stop` hook's `reason`. Asking the model to pass a reason on
would start a turn for each failure and leave the words to the model. The owner has accepted this. Revisit when agy shows
its user a hook's message: its row then names that means, and the flow's case for it runs on agy too.

## Claude Code's receiver tells its user nothing of its own refusal

Claude Code shows its user nothing of a background hook, which the receiver is, but the wake it ends with. A cause that a
hook the session waits on meets too, such as a missing board or a refused credential, is told by that hook. Two causes
are not: the member's grants taken away, and a failure of the receiver's own while it serves. The member then reads
`deaf` and its senders are told, but its user is not told why. Telling it by a wake loops, as each wake's prompt arms a
receiver that is refused again, until Claude Code holds wakes back. The owner has accepted this. Revisit when Claude Code
shows a background hook's message, or if a session is seen deaf this way: the receiver would keep its reason on the
machine for the next prompt's hook to tell once.

## A turn's end the board could not take leaves its member working until the turn lapses

A harness's event waits on the board for 5 seconds at most, so a board that does not answer holds a session no longer
than that, but for a Codex session's start, which waits for its receiver to arm. An event given up on is not kept. A lost start is made good by the turn's next event. A lost end leaves the member
reading `working` until its turn lease has passed, 10 minutes by default, so a message sent meanwhile gets its
undeliverable fact that much later; a receiver that waits still hands it over. The session's user is told, but for
agy's. It takes a board out of reach just as a turn ends, and no event after it. Revisit if a member is seen working
long after its turn: the event would be kept on the machine and recorded later, as a read is.

## A post costs more the longer its thread is

Each post rewrites its thread's entry in the thread list whole. On the local board a post took 171 ms on an empty board,
227 ms into a thread of 2000 posts and 357 ms into one of 6000. A thread is one ask, so most stay short. Revisit when a
thread of thousands of posts is seen in use: the entry would then keep a summary and its posts apart.

## On NATS, the owner's unread entries stay until something receives for the owner

A member's unread entries are removed by its receiver's look, all but the newest, and the owner has no receiver. A starting forwarder walks
them all: the first post after its start took 488 ms with 2000 entries and 39 ms with none. Revisit when a forwarder's
start is seen to be slow on an owner's board: reading a message would then remove its entry.

## On NATS, the unread inbox of a member with no unread entry left asks about its whole history

A listing of what is unread reads the member's posts after the last one the server copied among its unread entries, which
the newest entry says. A forwarder that returns a retired member's messages removes every entry, so listing that member's
inbox with `--unread` then goes over each message it was ever sent, without its text, at two small requests each. So does
listing or counting a member's unread where every entry was removed before looks left the newest, until its next message.
Revisit if such a listing is seen to be slow: the return would then leave the newest entry too, and a pass over many
retired members would have to pass those by without using up its bound.

## What an agent said with `board ask` can be applied to an earlier turn

The turn record keeps what the agent said without the turn it said it in. Where the prompt's step gave up on a slow
board, an earlier turn may still be unfiled when the agent runs `board ask`, and that turn is then filed under the ask
named, and the later one by default. Both can be put right with `board file`. Revisit if a thread is found so
misfiled: `board ask` would then name the turn, which the prompt's note would have to tell the agent.

## A turn stopped in a session that is not taken up again is not posted

No harness's event tells of an interrupted turn as a turn's end does, so it is filed at the session's next event and posted at its
next turn's end. A session quit after the interrupt has neither. The owner has accepted this until the
effort `ROADMAP.md` names for it, posting a turn that was stopped as its session ended, closes it.

Two prompts are left out by choice. Claude Code gives a prompt aborted before any answer back to its user, and the
next prompt then follows the same entry, so posting both would show an edited prompt twice. A prompt given to a harness without
a window is most often a script's. Revisit either when an owner misses such a prompt.

## A pasted board message is taken for one the board handed over

A harness can give a wake back into the editor, and its user then types beneath it and sends both. So the words of a
typed prompt are what is left once every message in the board's own form is taken out, whoever put it there. A pasted
message has the same form and goes too. It is not answered in its own thread, as the board is asked whether it was sent to
this member. Nothing here guards against anything. Revisit when a pasted message is missed: the same question to the
board would then decide what is taken out, so only messages sent to this member go and a pasted one stays in the
owner's words.

## Any agent that may write to the owner may post into any of the owner's threads

A post may join a thread that its sender or its recipient is a party of, and the owner is a party of all of theirs. So an
agent that knows a thread's id can post there, though it reads none of the other agents' messages. This lets a second agent
join an ask. Revisit when an agent is found writing where it should not: joining would then need the sender to be a party,
or to have been invited.

## A member that may record the owner's words can mark its own message answered

A recorded post of the owner's that replies to a message records that message as read and answered, as any reply does. The member
that records it may be the one that sent the message. No door does this, and the `record` grant already trusts the member
with the owner's words. Revisit when a member that is not so trusted needs the grant.

## On NATS, recording a post to another member is answered late

A member may record the owner's words to itself alone. The local board refuses any other recipient at once; on NATS it
is answered `queued` after 60 seconds, as if no forwarder ran. No door asks for it.
Revisit when a caller meets it: the command would then refuse it before asking.

## A pi prompt made from a template may not be known by the id its agent was told

A prompt is matched by its text, and pi expands a template between the event that tells of the prompt and the turn it is in.
Where the two texts differ, the prompt is posted under another id, and what the agent said of it with `--message` is lost.
This is reasoned, not run. Revisit by running a template in a real session before anything is built for it.

## A post the board failed on is asked for again as another post

A failure the board recorded is its answer for that id for good, so the post is asked for once more under a new id, and its user is
told if that fails too. Had the board taken the post and then failed, both would be there. This has not been seen. Revisit if
a thread shows the same words twice.

## Copies of attached files are never removed

A file is copied before its message is posted, since a member must never be sent a path it cannot open. A message refused
afterwards leaves its copies, as does one whose text is long gone from use. The forwarder also refuses a message whose
copies are not where the recipient's entry says, so a folder changed while one waits refuses it. Revisit when such a folder
grows large: the sender would then remove what a refused message left.

## The owner's conversations are not tested across operating-system users

No test runs an owner and their agents as separate operating-system users on one local board, since a test runs as one user.
A fault that only such a setup shows, such as a file one of them cannot read, would be found in use. Revisit before an
installation is set up so.

## What a listen gave is known to the listener alone

`board listen` settles a message by an acknowledgement of its own, which only the listener's own place among its messages
tells. It records no read, since being handed a message and having dealt with it are different facts. So a member that listens
and marks nothing read has all it handled counted unread: its inbox lists it so, and its retirement returns it to its senders.
What a returned fact means says that the message may have been handled, and `listen` says to mark what it gave with
`board read`. Revisit where `listen` records a read of its own: what it gave would then be unread nowhere.

## On NATS, a listing of whole messages over 64 MiB can be cut off

`board posts` and a recorder's `records` ask the server for whole messages in one listing, which the server sends as fast
as it can. It closes a connection it has more than 64 MiB waiting for, by its default, so a member that sent more than that
may not have its posts listed, and a recorder that has more than that to catch up on from one filter may not get past it,
where the reader is slower than the server. A member's look that asked for 80 unread messages of the largest size, 1 MiB,
in this way was cut off about every other time. An inbox is read in groups of bounded size instead, first where its
messages are and how large, and then the messages (`inboxGroups`). Revisit when such a listing is seen to fail, or when
either is next changed: both would read in groups as an inbox does.
