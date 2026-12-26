# retire-and-inbox: journal

Goal: a design and a plan for the roadmap entry "Retiring a member, and reading another member's inbox", on the
published views. An installation whose coordinators start short-lived agents waits on both; its needs were read from its
own design before this one was written.

## 2026-12-25: what the code gives, and the candidate design

Nothing here is approved yet; the choice of approach goes to the captain first.

**Read, and what it settles.**

- The grants tables are read by the forwarder at each pass, on both boards. On a local board commands read them too;
  on NATS members do not hold them.
- `mayShow` shows a message to its recipient and to whoever may read its sender. Nobody else can see what was sent to
  a member, and no command lists even a member's own received messages.
- On a local board the views already hold everything an inbox read needs: a member's head (its unread ids), the pages
  of posts by recipient, and each message's facts. No new view is needed.
- On NATS the same is reachable by subject filters on the recipient, and the `unread` bucket is keyed by recipient. An
  inbox grant is therefore more subjects in the reader's credential, so a new agent means a new credential for its
  coordinator, as with `read` today.
- The answers of `board state` and `board present` say a post waits unread for the member's next session. That is
  false for a retired member, so both must say it is retired. On NATS that needs something the forwarder publishes.
- `src/nats/undeliverable.mjs` throws as it loads if more than one outcome outranks `undeliverable`, because a write
  can expect one subject empty.
- A message that has an undeliverable fact is no longer followed by the forwarder, but is still unread. So retirement
  must look at the member's unread messages, not at the followed ones.
- An idle local forwarder ends, and editing a grants table starts none. The next board command, or a waiting receiver,
  starts one.
- owner-threads (implementing) changes the same files: grants, records, requests, decisions, permissions.

**Approaches to retirement.**

- A. The member's entry in the grants says it is retired and to whom, a candidate being `"retiredTo": "<id>"`. The
  forwarder refuses posts to it and returns its unread messages at its next pass. Who a member is stays stated in one
  place, and undoing it is an edit. It has no command of its own, and only whoever writes the tables can do it.
- B. A command, `board retire <id> --successor <id> --as <coordinator>`, under a `retire` grant, recorded by the
  forwarder. A coordinator without the tables can do it, it answers, and it records who did it. It adds a request
  kind, a record about a member rather than a message, and a second place that says what a member is, which can
  contradict the table when an id is defined again.
- Leaning to A. The waiting installation reaches the board through a door of its own, which either can serve.

**Candidate details, under either approach.**

- `returned` is a fact about a message, with the successor and a `means`. The text stays.
- A read recorded after it stands beside it and is the outcome, as with `undeliverable`. Order: read, returned,
  undeliverable. Both forwarder-written facts are appended only where no read is held.
- A returned message leaves the member's unread and unacknowledged lists, so neither a receiver nor `listen` hands it
  over again.
- A post is refused `retired` only to a sender that may address the member, after `not-granted` is judged.
- A successor that is itself retired is followed to the one that is not. A successor no table defines, a cycle, or two
  tables that disagree is a fault that retires nobody, since returning mail cannot be undone.
- The retired member itself may still post and read.
- Inbox: a new grant list `inbox` beside `address` and `read`, giving messages to the named member; a member reads its
  own without a grant. A command lists them with their facts, all or unread only. Widening `read` instead was ruled
  out: the roadmap asks for a grant of its own, and it would widen every existing grant.
- What is stored changes, so `BOARD_FORM` and the recorder's `VIEW_FORM` change.

## 2026-12-25: the captain picked approach A

A member is retired in the grants table: `retiredTo` in its entry names the successor. The captain asked for the design
and the plan to be written on it, and raised no objection to the details proposed with the choice (the refusal, the
`returned` fact, a successor always required, a faulty successor retiring nobody, the `inbox` grant and command).

## 2026-12-25: settled while writing the design

- **A returned fact and NATS's one condition a write.** A write to the stream can expect one subject empty, and the
  undeliverable append already expects the read's. With a third outcome, a guard would need two. It is not needed: only
  a read can arrive from outside the forwarder, so both of the forwarder's facts expect the read's subject empty, and
  the order of outcomes settles the pair that two forwarders at once could leave.
- **The step is stateless.** It asks for each retired member's unread messages every pass. Remembering whom a run has
  closed was considered, to save one look a member; it would miss a post another forwarder recorded under older tables
  just before it stopped. A pass already makes one look a member for its requests.
- **NATS publishes the retired members,** one key each, looked up by id. One record holding them all was simpler to
  write and would have shown every member the ids of all retired ones.
- **Inbox grants and the credential's size.** Measured by adding the new permissions to what `permissionsFor` gives
  today and encoding it, against 61,440 bytes. Under four view names a coordinator holds 12 to 15 agents by read and
  inbox, 17 to 22 by inbox alone; under one, 23 to 32 and 54 to 73. The ids were
  `<11 characters>/<13>/workstream-number-NNN` and `team/member-NNN`. One name was chosen: two inbox reads by one member
  at once wait for each other, which a listing already does when every name is held.
- **A fault in a retirement takes only the retirement.** Leaving the member undefined, as two tables naming different
  users do, would have cut off a member at work because of a slip about its successor.

## 2026-12-25: the plan written; a fresh builder had no question left on the design

The builder check read the design against the code and returned "Nothing important left". The plan follows it in ten
tasks, rules first. Whichever of this effort and owner-threads reaches `main` second merges the other's.

## 2026-12-25: review round 1, nine findings, all taken

- **"Is it unread" was asked in five places, each by looking for a read:** the receiver's commit of a wake, the local wake
  record, the NATS walk, the NATS count and the inbox. One predicate now answers them all. Without it a returned message
  could be handed over on NATS after a forwarder stopped half way and the retirement was undone.
- **A sender would have been told to wait and to write elsewhere at once,** since every fact carries its advice. Advice now
  goes with the outcome alone, which also changes an undeliverable message that was read later.
- **`BOARD_FORM` collides silently** with owner-threads, which raises it to the same number on its branch. The value is
  named in words, so the second merge conflicts instead of passing.
- **An undone retirement is written, not removed,** since a removal's marker lapses after a second.
- `listen` on NATS would have spent its wait passing returned messages; the return step reported no progress; the
  commands' contracts did not name the new fact and reader; a successor may be one the sender cannot address.

## 2026-12-25: review round 2, seven findings and the nits, all taken

- **The advice told a coordinator to write to itself,** in the very case the effort is for: an agent retired to its
  coordinator. One sentence, true whoever reads it, now serves the refusal and every `means`; choosing the wording by
  the reader would have needed the reader in answers that do not have it.
- **`listen` on NATS could run past its published bound** while it passed over returned messages. The contract now says
  each may add to it, once. Bounding the skipping lost: it would answer "nothing" while a message waits.
- **The credential numbers were a best case and named the wrong id length.** Issued through the real minting, a
  coordinator holds 22 agents by read and inbox with long ids, and 14 where they address ids of two lengths.
- **A successor whose entry is removed opens the retired member again.** Kept, and now stated, since a faulty retirement
  retiring nobody was part of what the captain was shown with the choice. Refusing posts on a broken retirement was
  considered: it would refuse on a statement the board cannot follow, and could name nobody to write to.
- **A retirement is asked about only where the board holds nothing under the post's id,** which removes an exception for
  a recorded post whose text is damaged.
- Intended changes to the NATS permission cases and to A24's flow were unnamed, so a builder would have taken them for
  regressions. One case in the flow every harness shares was added, as `CLAUDE.md` asks for each guarantee.

## 2026-12-25: review round 3, one finding, closed by taking a mechanism out

- **`listen` no longer looks at returns.** Skipping returned messages had drawn a finding in every round: it spent the
  wait, then broke the published bound, then needed a request for every message pulled, whose failure held the member's
  later messages back. What they shared was that listening was made to depend on a message's outcome, which it does not:
  a message already read is still listened to on both boards. It is left as it was, a returned message included. What is
  given up is that a member which only listens may be given a message whose sender was told to write elsewhere; its facts
  say so, and a read then recorded is the outcome.
- Retirements are published after a pass's requests, so a slow write holds none up. Cases that undo a retirement wait for
  a whole pass, since a pass under way may still hold the older tables. The outcomes move to a module of their own.

## 2026-12-25: review round 4 found nothing meaningful, and the planning ends

Its nits were folded in: a long local mailbox is returned in commits of a bounded size, since one commit of tens of
thousands of facts outlasts the forwarder's lease; the `board-state` door says a member is retired as `board state` does;
the flow runs `present` and `heartbeat` too; and an unread message to a member that is not retired is asserted untouched.

Over the four rounds the findings that repeated came from one mechanism, `listen` made to depend on outcomes, and ended
when it was taken out rather than when it was handled better.

## 2026-12-25: what bounds a credential, asked by the captain; the plan is not approved yet

- **The 64 KiB line and the 60 KiB credential are the board's own choices** (`max_control_line` as the README asks an
  installation to set it, and `MAX_CREDENTIAL_BYTES`, 4 KiB below). NATS's default line is 4 KiB; the setting takes any
  value up to 2^31-1 and needs a restart to change.
- **The hard bound is 1 MiB a credential,** fixed in the server's token library (`MaxTokenSize`, jwt/v2 2.8.3), not in a
  setting. Seen against nats-server 2.15.3 with the line set to 8 MiB: a token of 1,048,546 bytes was accepted and one of
  1,048,597 refused. With a line of 1 MiB, a coordinator of 100 agents in the design's costliest case (320,848 bytes)
  connected in about 10 ms; by the growth measured, about 340 such agents fit in 1 MiB.
- Not measured: a server's memory and speed with many such credentials. A longer line also lets a client that has not yet
  authenticated send that much.
- **Where the documentation goes is open.** The README is being rewritten in another session, so the plan's README steps
  wait for the answer on placement. `check:docs` ties the command forms to `README.md`.

## 2026-12-25: owner-threads changes the NATS address that T7 builds on

Told by that effort and checked on its branch, which is not on `main`: the recipient is one token of an address, so the
credential no longer grows with the lengths of the ids a member addresses. The agents a credential holds are measured
again after the merge. Its `mayPostUnder`, as committed there, takes a member that lists the posts to it for one that may
not post, which T7 would make true of every member; that effort is changing it to look at the member's own facts by
sender, which T7 does not list for a member that posts. The plan holds the case that proves the two meet.

## 2026-12-25: the captain asked for the longer credential in this effort; the plan is still not approved

The design's P-ROOM and the plan's T7 hold it; the tasks after it moved up by one, so the owner-threads note above means
the plan's T8.

- **The line is 1 MiB and the credential 4 KiB less,** the most a server can be made to take, so there is no next raise.
  At 64 KiB the measurement gave the design's earlier table again, so its figures at 1 MiB compare with it.
- **Inboxes are listed under every view name after all.** One name had been chosen for the room alone. With the room
  there, it was a special case at every listing that bought nothing needed: 214 agents fit in the costliest case, against
  338 under one name.
- **A server left at 64 KiB was seen to fail badly.** Its member was refused `no-board`, sometimes with "maximum control
  line exceeded" and more often with a bare connection reset, so the cause cannot be told from the error. Issuing
  therefore connects once with the credential. Having `board provision` try a long line was the alternative: it asks the
  question once, long before a credential needs it, and would refuse installations whose credentials all fit.
- **The exposure before login was measured,** with 200 clients that send an unfinished line and wait: about 500 MiB at
  1 MiB against 70 MiB at 64 KiB, held for the server's 2 seconds. `max_connections` counts such clients. The setting is
  the whole server's, which matters where the board shares one.
- An open connection costs the server about nine times its credential's length in memory.

## 2026-12-25: review round 5, on the longer credential: four findings, all taken

- **A lookup by id asked one filter after another,** which only the short credential had kept bearable: 13.2 s for 600
  filters over a 20 ms link, seen again here, and 94 ms asked together. The limit had been bounding more than the
  credential, so what else it bounded was looked for: a recorder's listings, already in the technical debt, are the other.
- **The refusal of an issued credential named a cause it could not know.** A full server would have been answered with
  advice to raise a setting that was already right. It now gives what was seen and makes the setting a condition.
- **The case for it used a line of 16 KiB,** about what a member's fixed permissions alone take. It uses the 64 KiB an
  existing installation has, which is also the case worth proving.
- **A table's change started no forwarder** where a system starts it on requests alone, so a retirement could wait
  for an unrelated post. The recipes watch the grants folder too. That each platform's watcher sees a rename there is
  not yet run.
- Not taken: the wording for a member whose credential lacks its own inbox. A new form takes a new account and new
  credentials, so no such credential reaches the board.

## 2026-12-25: review round 6: four findings and a smaller one, all taken

- **The line needs no restart.** This journal says above that it does; that was wrong. Seen on nats-server 2.15.3: a
  reload applies `max_control_line` and `max_connections`, and a client connected before stays connected.
- **An idle forwarder's last look asked about requests alone,** so a table changed after its last pass was missed. It
  asks about messages to return too.
- **A chain that leads into tables that disagree** had no case, and the likely wrong code would have returned messages
  for good. The rule is now stated once: a chain retires only where it ends at a member with no successor stated.
- **`inbox --unread` on NATS asks for all its messages' records together,** for the reason round 5's look-up does.
- **A shorter line is allowed, and said,** since issuing proves the fit: an installation with few agents need not take
  the exposure before login. 1 MiB stays what the board asks for.
- Rounds 5 and 6 share one cause: a request for each item, awaited in turn, which the short credential had hidden. The
  design's other reads were looked over for it; what is left is a recorder's listing, already recorded.

## 2026-12-25: review round 7: four findings, all taken

- **Nothing said how a retired member is cleared away,** though agents are short-lived and a coordinator's room is
  finite. Its place in others' lists goes once its inbox shows nothing unread; its own entry stays while anyone may write.
- **A pass asked about each retired member in turn,** a round trip each on NATS, for good. It asks about all at once.
  Remembering whom it had closed was suggested again; asking together keeps the step without memory at the same cost.
- **Round 6's last look asked what was unread,** so one damaged message would have kept an idle forwarder from ever
  ending. It asks whether the tables retire otherwise than at the last pass, which is what it was for.
- **`max_connections` lowered by a reload closes connections,** seen by the reviewer; the README text says what to count.
  A login over a slow link is named as a cause too.
- An unread inbox is read seven messages at a time: 300 messages of 1 MiB asked at once had the server close the
  connection. `board posts` meets the same bound today, which this effort leaves as it is.

## 2026-12-25: review round 8: two findings, both taken

- **An inbox past 64 MiB would have disconnected its reader,** every time: a listing delivers whole messages, and an
  unread entry holds its post. Round 7's groups guarded only the second step. Both forms now list addresses and sizes
  and then read in bounded groups. Seen: 100 entries of 1 MB listed without their text over 200 members' filters in
  22 ms, over 1,000 in 78 ms, a removed entry's mark still told apart.
- That listing also answers for all retired members at once, so the forwarder's two asks became one.
- Facts are got by message, so a coordinator no longer lists them: 264 agents in the costliest case, where it was 214.
- **"Before it read the message" claimed too much.** A member that only listens marks nothing read, so what it did would
  come back as undone. The fact says the board holds no read. Not returning what was listened to was considered: on NATS
  only the listener's consumer knows it, and a message taken by an agent that then died would end in silence.

## 2026-12-25: review round 9: nothing in the way, two corrections of the text, both taken

- Clearing a retired member from others' `address` lists would have cost senders the successor's name and gained no room;
  only the `read` and `inbox` lists take room.
- The listing without text is made in the plan's T5, its first user, rather than in T9.
- Not taken: having the forwarder look a damaged message up by its recipient's id length rather than under the member's
  filters. It is a tidier look-up on a path only damage reaches, and changes nothing a member sees.

## 2026-12-25: review round 10: four findings, all taken

- **A NATS pass asked every member's slots in turn,** and this effort is what makes members accumulate: some hundreds
  over a 20 ms link would outlast the forwarder's lease. It lists the waiting requests once, without their text.
- **A receiver's look had the 64 MiB fault that the inbox had,** and the fix was being built beside it. It uses it.
- **A case over a counting store** would have broken `TESTING.md`; the count is taken at the wire's stand-in.
- **A running coordinator keeps its first credential.** The documents say to grant agents ahead, and what to do
  otherwise. A keeper that takes a replacement on the same socket would remove the case. It is a mechanism of its own, so
  it is a question for the captain and not in this plan.
- Rounds 5 to 10 kept finding one thing in new places: work whose size the short credential, or few members, had kept
  small. Every listing, first look and loop in `src/nats/` was then read for it. What is left: `board posts` and a
  recorder's `records` list whole messages, which the plan records as debt; a recorder lists once for each member it
  reads, recorded already; and a forwarder that starts reads the unread entries one at a time, reporting progress after
  each, so its lease holds and only its start is slower.

## 2026-12-25: review round 11: the return step's look is redesigned, and the look for requests is an existing call

- **The step without memory was the mistake.** It drew findings in rounds 6, 7, 9 and 11: a member retired once was asked
  about for ever, each answer made the asking cheaper, and the idle ending needed a question of its own beside it. A run
  now holds which retirements it has settled, and a later post unsettles one. The reason memory was refused at first, a
  post another forwarder recorded under older tables, is what the run already sees as it follows new posts. The last look
  asks the same thing, so its own comparison of tables is gone.
- **The look for waiting requests** was planned on a consumer in round 10. The stream can be walked with the call the
  forwarder already makes, which needs no permission, no second read and no consumer that a server may refuse.
- **What a fault in a step comes to** was said two ways. It is what the code does today for the undeliverable step.

## 2026-12-25: review round 12: two findings, both taken

- **A pass bounded by a count of requests could starve the board:** a deferred request stays in its slot, so enough of
  them at the front would have held up everyone. The bound is the last request waiting as the pass begins.
- **A listing costs the server more with a longer credential,** seen by the reviewer: 10 ms at about 850 KiB. It weighs
  on a recorder of hundreds of members and on nothing else here, and is stated so that what fits is not read as what
  serves.

## 2026-12-25: review round 13 found nothing meaningful, and the planning ends again

Its nits were folded in: contracts a task makes false are in its files, a listed size is always a number, and an
unanswered step of the request walk is said and the walk begun again at the next pass.

Open for the captain: approving the plan; accepting that a member which only listens has what it handled returned as
unread; whether a running keeper takes a replacement credential, which is not in this plan. Where the documentation goes
waits for the readme session.

## 2026-12-25: approved, and `main` merged before the build

The captain approved the plan, the `listen` limitation included. `README.md` is held until the captain's own session on it
says where this is documented; only what `check:docs` forces goes in.

`main` was merged with agy-parity and owner-threads (`34244b2`), with no conflict, and the quick gate passes on it. It holds
board form 6 and view form 3, so this effort's are `'7-returned'` and 4.

- **The agents a credential holds, measured again** by encoding what the issuer would mint with T8's grants added: 369 with
  28- and 47-character ids and 490 with 9 and 15, inbox and posts read; 579 and 765 with the inbox alone. A recipient is one
  token now, so how many lengths of id an agent addresses no longer counts. A recorder with 14-character ids reads 763, a
  member that may post 1,379.
- **Three places the design's own rules reach and the plan did not know of,** decided here from those rules, each reversible:
  - A thread's count of unread posts follows the one rule for unread, so a returned post leaves it.
  - `board members` and the others in a thread are given with a state, whose meaning says to wait. A retired one is given
    with its successor instead.
  - A post a member records for its owner is not refused `retired`. The refusal exists because a post would wait for a
    session that never comes, and a recorded one is read as it is recorded. Refusing it would lose an owner's words typed to
    a session still running.
- **One publisher for what a NATS board tells its members of the tables.** The part that publishes whom each may address
  already keeps the guarantee a retirement needs against a paused forwarder, so T6 makes it serve both.

## 2026-12-25: decisions the build took, none visible to a user of the board unless said

- **The grants table is read in a part of its own** (`src/grants-table.mjs`), because a retirement in it is refused by rules
  that would have taken the grants' module past the size a file is kept to.
- **The kinds that end a message are listed once** (`src/outcomes.mjs`). A fact's own answer no longer says it is the
  outcome; the message's facts together do, since a later read outranks a return.
- **On NATS one constant names the outcome a recipient writes,** in place of a guard per kind.
- **A retirement is asked after the check for a post already recorded and before the thread's checks,** so a post sent
  again is answered as the one it was, and a refusal names the successor first.
- **A post with `--attach` to a retired member** can still be refused for its files, or have them copied, before the board is
  asked. Found in the review of the refusal. The command asks for the files first, so it is closed with the commands.
- **Two holes in the proof of the longer credential,** found in review: that a credential is recorded as issued before the
  server is tried with it, and that a look-up which fails is not taken for an absence. Both have cases now.
- **The return step was built with its rules among its calls to the board,** and four of them could be broken with every
  test green: whose successor a message names, that a settled member is left alone, that it is settled only after its
  returns are written, and that a pass publishes them. It is a walk over asks now, as deciding a request is, so unit cases
  hold the rules and both boards share them. It differs from the plan in one way: a pass appends the returns of every
  member it looks at together, and settles them together.
- **What a pass writes besides its requests' outcomes is one total,** so a step cannot be left out of what the pass counts
  or publishes.
- **A board cannot leave out telling a run of new posts.** The first build let it, and a late post to a retired member would
  then never have been returned, with nothing failing.
- **A NATS forwarder has no last look for a retirement,** since a NATS board refuses to end idle. Every pass looks.
- **A NATS member with more waiting than the server holds for one connection** was cut off by the server as it looked at its
  unread entries. It asks for their addresses alone now.

## 2026-12-25: a post with files asked for again, and what the lists prove

- **Files sent again under an id the board holds** were first given a rule of their own where the recipient had been retired
  since, forgiving a folder that is gone. Two reviews showed it answered three like cases three ways. A held post is judged
  as for any recipient now, a missing folder refused `no-attachments`. The other way, forgiving it for everyone, would hide
  that a file changed since, and the sender loses little: the message is held and has its own facts.
- **One part publishes whatever a NATS forwarder tells members of the tables,** a dropped list and an undone retirement
  being the same rule, a key emptied and never removed. The plan's `publishedLists` and `retirementChanges` are both it.
- **A forwarder paused between reading what is published and writing can still show an undone retirement** until the next
  pass of any forwarder, where the other one found nothing to write. It is corrected within a pass and left so.
- **A refused inbox on NATS says what to do in the refusal itself,** as the design asks and the plan put in the help alone.
- **I committed one change with a failing integration case** (`14816a9`), since the step that was to stop me did not. The
  failure was the server's own, met under load and recorded in `TECH_DEBT.md`; the step reads each result now.
- **Two faults `main` has too were found while T10 was reviewed,** neither of them caused by this effort nor on the way to
  its goal: a user told a read was lost that the board recorded, and no real harness's flow showing a read kept. Both are
  in `TECH_DEBT.md` with what closes them, and told to the captain, since the second touches a rule of `CLAUDE.md`.
- **On NATS a return ends "unread" twice,** by the fact and by the entry removed, so breaking either alone leaves the flow
  green there. Each has its own cases.
- **A post with files looks up the id it is sent under before anything is copied,** whoever its recipient is, so the command
  asks nothing about retirement and the rule is whole in one core. It costs one read, and a look-up that fails refuses the post.
- **An id the board holds for another post** is refused `retired` before files are copied for a retired member, and
  `id-reused` by the forwarder where there are none. Left so: both refuse it, and each names something to put right.

## 2026-12-26: the final review of the whole branch

Three readers took the branch whole: one its correctness, one its conventions, one the flows it meets and does not touch.
The third found what no task's review could, two faults with one cause: code that took who may see or act on a message from
its sender or its recipient alone, where the inbox grant adds a third party.

- **An agent's answer to its owner was lost** once its coordinator had replied to the owner's message, since the turn's
  filing asked whether the message was answered and not whether the agent had answered it. It asks for the agent's own reply
  now, among what it posted since, which the port's `posts` gives at a cost that does not follow its history.
- **A recorder refused its own view** once a retired agent left its inbox list, since it knew its board by being shown one
  message of each sender. A position names its board now: a local record by the token it was made with, a NATS board by when
  the server stored its first record. A rejected way was to ask for a message of each sender and recipient, which still
  refuses a recorder whose only listed member left. What it costs: an older copy of a local record put back is the same
  board, so a recorder's view is removed with it, as `KNOWN_LIMITATIONS.md` says.
- **The stored forms keep the values this branch gave them,** as no build of it was released. A board or a recorder's view
  made by an earlier build of the branch is not one this build reads.
- **`README.md` describes the old check of a recorder's view.** Its correction is held with the rest it owes.
- **A long mailbox on NATS held up every member's posts,** 28 s for 300 messages over a link of 10 ms, and the forwarder's
  lease ran out meanwhile. A watching forwarder returns 20 a pass now, written side by side, and the worst post waited 4 s.
  A pass is listed in one place, step by step, since the same change showed three functions had to be held to follow it.
- **A local board returns a mailbox whole.** Bounding it would need its core to know a message whose return can never be
  recorded, which it lists again at each look. With 1,000 unread a post waited about 22 s, and an agent closed as its work
  ends seldom leaves many, so it is in `TECH_DEBT.md`, with the undeliverable step's own burst on NATS.
- **The NATS stand-in had grown into a store of its own.** It keeps nothing again: each case gives the answers it needs.
- **A recorder went on over an older copy of its board** once a position named the board alone, since a copy has the
  board's name. That was refused before, so the fix had made a loss silent. A position now also carries what the board
  said of the last records it gave, which an older copy cannot say: a local commit's token, and on NATS when the server
  stored each filter's last record. A real snapshot taken and put back showed NATS has the case too. Comparing how far the
  board had come was not taken, as it stops telling once the board is past that place.

## 2026-12-26: closing entry

**Shipped.** A member is retired in the grants table by naming its successor, and what it had not read is returned to its
senders. `board inbox` reads a member's own messages and, under a grant, another's. A NATS credential may be up to 1 MiB.
The work is `3183df2..` the branch's tip.

**What went wrong getting there.**

- **The design did not ask who else had relied on a message having two parties.** An inbox grant lets a third see and
  answer it. The filing of an agent's answer and the recorder's check of its view both broke, neither in the design's table
  of flows, and both are in it now.
- **The first fix of the recorder's fault made another loss silent.** It was found because the fixes were reviewed as new
  work and not only against the finding they closed.
- **Rules were first written among calls to a board or a server** in the return step, the sending of files and the inbox on
  NATS. Each came back from review as a hole in the proof and moved to a core. The plan named files, and not which part
  was to hold each rule.
- **A long mailbox was not measured until the final review.** The design said the forwarder keeps its lease through one. A
  step further down did not, and nobody had asked what other members wait meanwhile.
- **I committed once with a failing case, and once started a gate on files that held conflict markers.** A step now reads
  each result before a commit. The second was caught by hand.
- **What the documents said of a record damaged by hand was first written from one case and stated of all.**

**Closing passes: three.** The first held each acceptance criterion against the tests that name it, and found what setting up
a NATS server owes the README missing from its roadmap entry. The second found the two flows missing from the design's
table. The third compared the forms, the recorded debts and `TESTING.md` with the branch, and found nothing more; the last
review's note on a recorder and a lagging server went to the cluster's entry in `TECH_DEBT.md` with it.

**Recorded for later.**

- `ROADMAP.md`: what the README owes, held for its rewrite.
- `TECH_DEBT.md`: a local board returns a mailbox whole; many messages undeliverable at once on NATS; what a long credential
  costs a server; a listener made again as the server removes it; and two faults older than this effort, a read told as
  lost that the board holds, and no real harness's flow showing a read kept.

**The review of the project's agent documents** ran after the closing passes, and the captain approved what it proposed.
`AGENTS.md` names the three ends a message has, says that a message can have more parties than two and what a design that
adds one must list, and names a board's adapter among the places that hold no rule. A rule on work whose size grows with
the board is attached to the adapters and the forwarder. A document of general policies, read in every session, was not
made, as it would repeat `AGENTS.md`.
