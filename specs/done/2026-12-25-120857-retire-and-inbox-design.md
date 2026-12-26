# Retiring a member, and reading another member's inbox

**Journal:** [`journal.md`](../../efforts/2026-12-25-retire-and-inbox/journal.md), which holds the reasons for each choice
below and the alternatives that lost.

## 1. The problem

An installation whose coordinators start short-lived agents cannot yet run on the board alone. When an agent's work is
done, its mailbox stays open: a post to it is delivered to nobody, and each unread message ends as undeliverable, whose
advice is to wait for the member's next session, which never comes. And a coordinator cannot see what its agents have
not read: a message is shown to its recipient and to whoever may read its sender, and no command lists what a member
was sent, not even to that member.

**The claims this effort makes true.**

- A post to a retired member is refused, and the refusal names whom to write to instead. Each message the member had
  not read ends in a fact that says it was returned and names the same successor. Its text stays.
- A member lists what it was sent, all or only what is unread, with what became of each. A coordinator does the same
  for each member whose inbox it is granted.
- On NATS, a coordinator holds the grants of some two hundred agents or more in one credential, and a credential the
  server's settings do not take is refused to whoever issues it, with what to change.

The first two hold alike on the local board and on NATS, and in every harness: no harness's door changes, and the one
place a session meets a returned message, being handed none, is in the part every receiver shares.

**Non-goals.** Pushing anything to a sender: it learns of a returned message as it learns of an undeliverable one, by
asking for its facts. Sending a returned message on to the successor. Retiring by prefix, removing a retired member's
messages, and changing a NATS member's grants without a new credential, which the roadmap's shared-board entry holds.
A record of who retired a member.

**Anti-goals.** A message closed as returned because of a mistake the board could have seen in the tables. A second
place that says what a member is. An inbox that shows a reader anything its grants do not.

## 2. Approaches

1. **Chosen by the owner: a member is retired in the grants table,** by naming its successor in the member's own
   entry. What a member is stays stated in one place, and a member cannot be retired without a successor. It has no
   command and records nobody as having done it, and on NATS only whoever holds the tables can do it.
2. **A command under a grant of its own,** recorded by the forwarder. It answers at once and says who did it.
   Rejected: it adds a request, a kind of record about a member rather than a message, a way to undo it, and a second
   statement of what a member is, which can contradict the table.

For the inbox, **widening the `read` grant** to cover what a member receives was rejected: it would silently widen every
grant already given, and what a member says and what it is told are different things to be trusted with.

## 3. The parts

The board's shape stands: tables that say who a member is and what it may do, one record of posts and facts that the
forwarder alone writes, and commands that read what is published from it. This effort adds two words to a table's entry,
one kind of fact, one step to the forwarder's pass, and one command, and it raises how long a NATS credential may be.

### P-ENTRY: what a member's entry says

```text
{ "members": {
  "run/lead": { "address": ["run/builder"], "inbox": ["run/builder"] },
  "run/builder": { "address": ["run/lead"], "retiredTo": "run/lead" }
} }
```

- **`retiredTo`** retires the member and names its successor. A successor that is itself retired is followed to the
  first that is not, and that one is the successor the board names. A fact keeps the one it was written with.
- **`inbox`** lists the members whose inbox this one may read. It grants what was sent *to* them, as `read` grants what
  was sent *by* them.
- **A member that several tables define** has the union of their inbox lists, and is retired where any of them
  retires it.
- **A retirement that cannot be followed is a fault and retires nobody:** a successor no table defines, a chain that
  comes back to itself, or tables that name different successors for one member. A chain retires only where it ends at a
  defined member of which no table states a successor, so the fault holds for each member whose chain meets it. The forwarder says it as it says every fault in the tables, and the member's other grants stand.
  Returning a message cannot be undone, so the board does it only on a statement it can follow to its end.
- **A successor's entry therefore stays for as long as a member is retired to it.** Where it is removed, the retired
  member is open again: posts to it are taken and wait, nothing more is returned, and the forwarder says why. Once the
  successor is put right, what waited is returned.
- **Only a member the tables define is retired.** One they leave undefined, as where two tables give it different users,
  has nothing returned. A table refused whole states nothing, a retirement included, and the other tables stand;
  where it held a later part of a chain, messages returned meanwhile name the last successor the others give.
- **A retired member is cleared away in two steps.** Once the board says it is retired and its inbox shows nothing
  unread that can be read, everything it had is returned,
  and other members' `read` and `inbox` lists may drop it, once they need its messages no more: a coordinator's credential
  then has room for the next agent, so the room is for the agents listed at one time, not for all there ever were. Its
  own entry, and its place in others' `address` lists, are what tell a sender of the successor, so they stay for as long
  as anyone may still write to it; they take next to no room. Without the entry the member is no member: a post to it is refused as to any
  stranger, nothing says it was retired, and what was not yet returned never is.
- **A retired member is still a member.** It may post, read and list as its grants say. Only what is sent to it changes.
  What its owner types to its running session it still records, as a post from the owner that is read as it is recorded:
  nobody sent that through the board, and it waits for no session.

### P-REFUSED: a post to a retired member

The forwarder refuses it `retired`, naming the successor in the reason. It is judged after whether the sender may
address the member, as every rule about a post is, so a sender that may not is told that alone. That
is the order of the rules and hides nothing, since any member may ask whether another is retired (P-SAID). A post the board already
holds is judged as it is for any recipient, whether or not that one has been retired since: the retirement is asked about
only where the board holds nothing under the post's id.

**One sentence says where to write instead, in the refusal and in every `means`,** and it is true whoever reads it. The
reader may be the successor itself, as a coordinator that retires its agent to itself is, and its grants may not reach
the successor. So the sentence says that the successor takes the retired member's place, and that any other member
writes to it instead, which takes a grant.

### P-RETURNED: what becomes of its unread messages

**A `returned` fact** says that the message's recipient was retired while the board held no read of the message. It is by
the recipient, as an undeliverable fact is, and carries the successor's id and what it means for the sender. It does not
say that nobody saw the message: a member that takes its messages with `listen` and marks none read may have done what
one asked. What the fact means says so, so a sender asks before it gives the work out again, and `listen` says that a
message is unread until its caller marks it read.

**One rule orders a message's outcomes: read, then returned, then undeliverable.** The first one held is the outcome.

- A session that was already handed the message can still read it. That read is recorded beside the return, and is the
  outcome.
- A message already undeliverable is returned as well, since the advice to wait no longer holds.
- **Only the outcome says what to do.** A fact that a higher one outranks is still answered, with what it carries and
  without its `means`, so a sender is never told to wait and to write elsewhere at once.
- The forwarder writes neither of its two facts for a message whose read is held as the record takes the write.
- Of the two, the forwarder writes no undeliverable fact for a message it finds returned. Two forwarders running at
  once may leave both on a NATS board, which takes one condition a write, and the order still gives one outcome.

**A returned message leaves the member's mailbox.** A message is unread while it has neither a read nor a return, and
that one rule answers every place that asks: what a receiver is handed and what it leaves out as it commits a wake, how
many messages wait, which hand-overs a wake record still keeps, how many of a thread's messages are unread, and what an
inbox lists as unread. So a message returned
between a receiver's look and its wake is left out of the wake, as one read then is. One returned after that has been handed over, and may still be
read. The message stays in the record, whole, to be shown to whoever may read it.

**`listen` is as it was.** It gives each message once, settled by being listened to and by nothing that became of the
message, so one already read is still listened to, and so is one returned. Its caller learns what became of a message by
asking for its facts, and the command says so.

**The forwarder returns a member's messages once it finds the member retired,** in the step after a pass's requests and
before it looks for undeliverable messages. A forwarder's run holds which retirements it has settled, each a member and
its successor. A member it finds retired and not settled has its unread messages listed, by address and without their
text, and returned, and is then settled. A message to the member that the run sees posted afterwards, as one another
forwarder recorded under older tables is, unsettles it again. So a member retired long ago costs a pass nothing. A run
that starts has settled nothing, so what a stopped forwarder left is completed by the next. The step reports its progress
as it writes, so a long mailbox does not cost the forwarder its lease. On NATS, where each message takes several round
trips, a watching forwarder returns a bounded number a pass and settles the member once a look finds fewer, so other
members' posts are decided between; no undeliverable fact is written for a member's messages meanwhile. A local board
returns a mailbox whole.

**A forwarder that ends idle looks once more, for requests and for a member retired and not settled.** A message whose
return cannot be recorded, in a damaged record, is said and does not leave its member unsettled, so it does not keep a
forwarder from ending.

**Retiring is undone** by removing `retiredTo`. Posts are taken again, and what was returned stays
returned. A post refused meanwhile stays refused under its id, as every refused post does, and is posted under a new one.

### P-SAID: who can see that a member is retired

`board state`, `board present` and `board heartbeat`, and the door that gives a harness the same state, say today that a
message waits for the member's next session. For a retired member that is false, so each also gives `retiredTo`, the
successor, and a `means` that says to write to it. A list of members, and of who else is in a thread, gives each one's
state too, so it names the successor of a retired one and says once what being retired means. What the member's session is doing is still given, since it can be running as its member is retired.

On the local board a command reads the tables. On NATS a member does not hold them, so the forwarder publishes each
retired member with its successor, and every member may look one up by its id, as it may a member's presence. The forwarder makes what is published equal to the tables in each pass, once it has decided the pass's requests. An undone retirement is published as
naming nobody rather than removed, so a second forwarder that was not looking still sees the change. A failure to publish
holds up no request, since they are decided by then; it is met as a failure of any
later step is.

### P-INBOX: reading an inbox

`board inbox --as <id> [--of <id>] [--unread]` lists the messages sent to `--of`, or to `--as` itself, oldest first.
Each is the post as `board posts` lists it, with its `facts` as `board facts` gives them.

- **A member reads its own inbox without a grant,** as it reads its own messages now. Another's takes the `inbox`
  grant, and is otherwise refused `not-granted`.
- **`--unread` lists the messages with neither a read nor a return.** Its cost follows the member's unread entries, not the
  member's history. Listing everything follows the history, as `board posts` does.
- **On NATS it is read in two steps, one way for both forms:** first where the messages are and how large, without their
  text, then the messages and their facts in groups of bounded size. A server closes a connection it has 64 MiB waiting
  for, so an inbox asked for whole would, once it grew past that, never be listed again.
- **It changes nothing.** Reading an inbox marks nothing read, acknowledges nothing, and hands nothing to a session.
- **A message whose post or facts the board cannot read** keeps its place as its id and why, since without its facts an
  inbox cannot say what became of it. `board show` still gives a post that can be read.

**The rule for who may be shown a message gains one clause:** whoever may read its recipient's inbox. Every answer about
a message follows that one rule, so `board show` and `board facts` answer a coordinator about its agents' messages, a
recorder granted an inbox records it, and a coordinator may reply in such a thread. Marking a message read stays its
recipient's alone.

**On NATS a grant is part of the credential,** so a coordinator is issued a new one when an agent is added, as `read`
grants require now. A session already running keeps the credential it started with, so an installation that starts
agents as it goes defines and grants them ahead, under ids it will use, and one credential then covers them. Otherwise a
command is given the new credential's keeper, or the session is started again, and the refusal says so. An inbox's posts and unread entries are listed under every view name its reader has, as everything
else it lists is, so nothing that lists asks which name it may use. Its facts are got message by message, and listed only
by a member that posts to nobody, for its records, as now. Listing under one name alone would make a credential about half as long, and was
rejected: it is a rule of its own at every listing, and makes reads that need that name take turns.

### P-ROOM: how long a NATS credential may be

A credential carries all of a member's grants, and a client sends it to the server on one protocol line as it connects.
Two limits bound it. The server takes a line up to its `max_control_line`, which the installation sets. And the server
refuses any credential over 1 MiB, which no setting changes.

**The board asks an installation for a line of 1 MiB, and issues a credential up to 4 KiB short of that,** which leaves
room for the rest of the line and stays under the server's own bound. It is the most a server can be made to take, so
the limit is not raised again; a member that needs more needs grants that name a group, which the roadmap holds. The
agents a coordinator's credential then holds, measured by issuing it:

| Ids of the coordinator and its agents | Inbox and posts read | Inbox alone read |
| --- | --- | --- |
| 28 and 47 characters | 369 | 579 |
| 9 and 15 characters | 490 | 765 |

**An installation changes its server before it issues longer credentials.** It sets `max_control_line` to 1 MiB and
reloads the server's configuration, which ends no connection. One whose credentials are all short may keep a shorter
line, and its smaller exposure: a line takes any credential 4 KiB shorter than itself, and issuing says when it does not. A server left at the 64 KiB the board asked for before still takes every credential that fits in
that, and ends the connection of a longer one, often with nothing said, so a member would be told only that the board
cannot be reached.

**So issuing proves the credential.** Once a credential is recorded as issued, so that it can be revoked, `board issue`
connects with it once, asks for nothing, and answers only if the server took it. Otherwise it gives no credential. A
server that ends a connection does not reliably say why, so the refusal claims no cause: it gives the credential's
length, what was seen, and the setting to raise if it is shorter than that credential takes. The proof is of the server
that was reached, as it was set then: another server of a cluster, or a setting lowered since, is not seen until the
member connects.

**A message is looked for under every grant at once.** A member finds a message by its id under each filter its
credential carries, since it may not ask by id alone. One after another, that takes a round trip for each member it may
read, which the shorter credential kept few: for 600 filters over a link of 20 ms it took 13 seconds, and 0.1 asked
together. So all are asked together, and finding a message takes one round trip however many members are granted.

**What a longer line costs,** measured on nats-server 2.15.3:

- **Whoever can reach the server can make it hold more, before it has logged in.** The server keeps an unfinished first
  line until the client completes it or its time to log in, 2 seconds by default, is up. 200 such clients took the
  server from 20 MiB to about 500 MiB of memory with a line of 1 MiB, and to about 70 MiB with one of 64 KiB. The
  setting is the server's, so it holds for every account on it. The server's `max_connections`, 65,536 by default, counts these
  clients: at 50, the same 200 took it to about 140 MiB. So the board's instructions ask an installation to bound
  `max_connections` by its memory, and to let only networks it trusts reach the server. The bound must leave room for
  every connection there is: a member has one for its receiver and one for each command under way, and the forwarder,
  recorders and the server's other accounts have theirs. Lowered below what is open, it closes the rest. A
  full server also turns members away, so the limit bounds the memory and does not end the exposure.
- **A connected member's memory follows its credential.** 100 connections with credentials of about 320 KiB took about
  290 MiB, and with 22 KiB about 25 MiB.
- **Every request that makes, asks about or removes a listing costs the server time that grows with the credential:** for
  the three together, 0.6 ms with a credential under 1 KiB, 4 ms with one of about 340 KiB and 10 ms with one of about
  850 KiB. Getting a message by its address does not. A coordinator does not notice it. A recorder makes a listing for
  each filter in every pass, so one that reads hundreds of members takes seconds a pass, and the most a credential holds
  is not a size to plan a recorder for.
- **Every connection sends the whole credential,** and each command makes one. The longest connected in under 40 ms on
  one machine, over TCP, TLS and WebSocket. To send 1 MiB within the server's 2 seconds takes about 4 Mbit/s. A
  member on a slower link is not let in, whatever the issuer's own link proved, so an installation with one raises the
  server's `authorization` timeout, which also lengthens how long an unfinished login is held.

### P-FORM: what is stored changes

A new kind of fact, and on NATS a new bucket, change the board's form, and the recorder's view gains the successor its
row carries. A board or a view of the earlier form is refused with the steps that start a new one, as the board does at
every change of form.

## 4. What the change reaches

| Existing flow | What it assumed | What holds now |
| --- | --- | --- |
| A receiver's hand-over, and the wake record's dropping of messages no longer unread | a message leaves the unread list by being read | it leaves by a read or a return, and both are dropped alike |
| `listen` | every post to the member is given once, whatever became of it | unchanged, a returned one included; one listened to and not marked read is returned as unread, and the fact says it may have been handled |
| `board facts` on an undeliverable message with a later read | the undeliverable fact always carries its advice | the advice is given with the outcome alone |
| A kept read asked for again after a return | the message is unread until its read is held | the read is recorded beside the return |
| The undeliverable step, and a local forwarder's idle ending | a message waits until it is read or undeliverable | a returned message waits for nothing |
| A post retried under its id | the recorded post answers | unchanged, whoever has been retired since |
| A reply to a message from a member retired since | the reply also marks its parent read and answered | the reply is refused and marks nothing; the recipient's own read still does |
| A NATS member's credential | a member that posts lists what it sent and not what it was sent | it lists its own inbox as well, as one that posts to nobody does already, whatever words its tables use |
| A NATS forwarder's look for requests | it asks each member's slots in turn, which few members kept short | it walks the requests waiting as the pass starts, oldest first, so a member that sends nothing, a retired one among them, costs a pass nothing |
| A receiver's look at its unread entries on NATS | they come with their messages' text, which a session past 64 MiB of them never gets through | they come without it |
| A message `answered` | by its recipient, or by a member that may read its sender | by one that may read its recipient's inbox too |
| `board issue` | a credential within the board's limit is one the server takes | the server has taken it once, or it is not given |
| A server set up for the board, and every other account on it | a client that has not logged in can have it hold 64 KiB | 1 MiB, once the installation raises the line |
| Finding a message by its id on NATS, for `show`, `facts` and a reply | a member reads few enough others to ask one after another | they are asked together |
| A local board whose forwarder a system starts on a request | only a request gives the forwarder work | a change to the grants tables starts it too, and a forwarder about to end idle looks for a member they retire that it has not settled |
| An installation that keeps its 64 KiB line | every credential the board issues connects | those that fit still do, and a longer one is refused as it is issued |
| `board members`, and a listing of threads | a member's state says what becomes of a post to it, and a post is unread until it is read | a retired member is given with its successor, and a returned post is not unread |
| An owner's words, recorded by the member they were typed to | the grants let the member record them | unchanged for a retired member |
| Filing what an agent answered its owner | a message `answered` was answered by the agent it was sent to | another may have answered it first, so the agent's own reply is looked for |
| A recorder telling its board's view from another's | the board shows it a message of some sender the view holds | an inbox it was granted may leave its list, so the position it reads from names the board, and refuses an older copy put back |
| The recorder | a reader's records are what it sent, was sent, and what those it reads sent | and what was sent to those whose inbox it reads |
| Faults in the tables | a fault leaves a member without grants | a retirement's fault takes only the retirement |

## 5. Acceptance criteria

Rules are proven by unit tests of the cores, what each board stores by the board port suite on both boards, and the main
flow by one flow on both. Each is checked with `node --test` on the file its plan task names, from the repository's
root, and by the full gate afterwards. At `e15bc0d` a table with `retiredTo` or `inbox` is refused whole, there is no
`inbox` command, a credential over 61,440 bytes is refused, and `board issue` prints one the server does not take, so
each new behaviour fails before its code.

| Id | Behaviour | Fails when |
| --- | --- | --- |
| A50 | `retiredTo` retires a member; a chain gives the last successor; an undefined successor, a cycle and tables that disagree are each a fault that retires nobody whose chain meets it and leaves the member's other grants; a member no table defines is not retired | a faulty retirement retires, or takes another grant with it |
| A51 | A post to a retired member is refused `retired`, naming the successor, only to a sender that may address the member; a recorded post asked for again is judged as before the retirement; the advice holds for the successor as its reader | the reason lacks the successor, it tells the successor to write to itself, an ungranted sender is told of the retirement, or a retry is refused |
| A52 | The outcome is read, then returned, then undeliverable; neither fact of the forwarder's is written once a read is held; only the outcome carries a `means` | a return stands over a read, or is written after one, or an outranked fact still gives its advice |
| A53 | A pass returns every unread message of a retired member, an undeliverable one among them, and no other; a second pass writes nothing | one is left, a read one is returned, or a fact is written twice |
| A65 | On NATS an inbox larger than the server keeps waiting for one connection is listed whole, and returning messages asks for no message's text | the server closes the connection |
| A66 | A NATS forwarder's pass asks once for waiting requests where there are none, whatever the number of members, and decides every one that waited as it started | a member with none is asked about, or requests that stay in their slots hold up a later one |
| A68 | A run lists a retired member's unread until a look returns all of it, and again only after a message to it is posted | a settled member is listed at every pass, or a late post is never returned |
| A67 | On NATS a member with more unread than the server keeps waiting for one connection is handed its oldest message | the server closes the connection |
| A54 | On both boards a returned message is not handed over, to a session of any supported harness, nor counted as waiting; its text is still shown and its fact names the successor | any of them gives it, or the text is gone |
| A55 | `state`, `present` and `heartbeat` give `retiredTo` and what it means, and stop once the table no longer retires the member | any of them still says to wait, or a retirement undone is still told |
| A56 | `inbox` lists a member's own messages without a grant and another's under one, and is refused `not-granted` otherwise; `show` and `facts` follow the same grant, and marking read does not | a reader without the grant is shown a message, or one with it marks it read |
| A57 | `--unread` lists the messages with neither a read nor a return, an undeliverable one included; every item carries its facts, and one that cannot be read keeps its place | a read or returned message is listed as unread, or a damaged one ends the list |
| A58 | On NATS the server lets a member list and get exactly the inboxes it is granted, and a coordinator of 200 agents, inbox and posts read, has a credential the issuer mints | the server refuses a granted read or allows another, or the credential is `too-large` |
| A59 | A recorder granted an inbox records it, and the view holds a returned fact's successor | the message or the successor is missing |
| A60 | A board and a view of the earlier form are refused | either is read |
| A62 | A server set up as the board asks takes the longest credential the issuer mints; a longer one is refused `too-large` | the server refuses one the issuer mints |
| A63 | `board issue` gives a credential only once the server has taken it; one longer than the server's line is refused, naming its length and `max_control_line` | a credential the server ends the connection of is printed, or the refusal says only that the server cannot be reached, or states as the cause what it cannot know |
| A64 | On NATS a member finds a message by its id in one round trip, however many members it may read | a filter is asked only once another is answered |
| A61 | Main flow, both boards: a coordinator sees its agent's unread message, retires the agent, the sender reads `returned` with the successor, a new post is refused `retired`, and the inbox shows nothing unread | any step differs |

**Preserved:** a board whose tables use neither word behaves as before. The existing suites hold that, unchanged but
for these, each intended: the form; the order of outcomes; what lists the kinds of fact; where an outranked fact's advice
is asserted; how many members make a credential too long; and on NATS what a credential lists, since a member
lists its own inbox and the forwarder removes unread entries.

## 6. Left to the builder

The wording of each `means` and reason beyond what is stated here, how each board keeps a returned message out of its unread list, and the names of modules and tests.
