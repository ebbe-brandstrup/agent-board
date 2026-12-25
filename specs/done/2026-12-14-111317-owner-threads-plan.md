# The owner's conversations are threads: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every ask the owner puts to an agent, from a reader or a terminal, is a thread on the board with a given id,
his messages, the agent's replies and their facts, in every supported harness, and one read lists them all.

**Architecture:** posts gain a given thread, fields and the forwarder's stamps; repeatable facts file, place and finish
them; the forwarder publishes one summary per thread and member. In a terminal, a prompt door tells the agent the ids
and a turn-end door posts both sides, filed by one pure rule.

**Tech stack:** Node 24 ESM, `node --test`, esbuild for `dist/`. No new dependency.

**Spec:** [`2026-12-14-111317-owner-threads-design.md`](2026-12-14-111317-owner-threads-design.md). Parts P-* are in
its section 4, criteria A34 to A47 in section 6, what is left to the builder in section 7. This plan restates none.

**Journal:** [`.journals/2026-12-14-111317-owner-threads.md`](../../.journals/2026-12-14-111317-owner-threads.md).

## Implementation handoff

- **Branch:** `implement/owner-threads`, merging into `main`; `main` at `e15bc0d`, never-silent included, is merged in.
- **Phase one, now:** T1 to T5, pure cores and one measurement. They touch no adapter, receiver or harness door.
- **Phase two, now that never-silent is on `main`:** T6 to T15, checked against it.
- **Beside it:** retiring a member and reading another member's inbox is being planned as an effort of its own, over the
  same grants, decisions and views. Whichever reaches `main` second merges the other's.
- **Order:** T1, T2, then T3 and T4 in either order; T5 any time. T6, T7, T8, then T9. T10, then T11 and T12; T13 to
  T15 last.
- **Gates:** the brief's quick gate on each task; the files `TESTING.md`, "Integration tests by change", names for what
  it touched. The full gate's last run is at the ship.

## Global constraints

- Tests follow `TESTING.md`; give any subagent that writes or reviews tests that instruction, naming the file. Each
  case is seen failing before its code; one break pass by hand after a task covers any case that was not. A case that
  proves a criterion carries its id in its title.
- Every rule is a pure core with unit cases. A board port case proves storage or order only, on both boards.
- A posted record is never changed. The forwarder alone writes the record and what is published from it.
- A harness is a row of data and one built door; no core branches on a harness. All four reach the same guarantees.
- A harness is run for real, with its model scripted, in every full gate (`harnessFlow`, `TESTING.md`). No case replays
  a harness's events into a door: a recording is a value for a unit case of the reader that interprets it.
- What an accepted harness gap in `KNOWN_LIMITATIONS.md` leaves out is filed at the member's next turn's end, never lost.
- A door fails open, and prints only what its harness's event takes. The Claude Code `Stop` door prints nothing.
- A member learns nothing of a message its grants do not show it, its id included.
- Every command explains itself (never-silent's P-SELF-EXPLAINING): its contract is in the table `--help` prints.
- A source file is at most 400 lines. No other project's name appears in the repository.

## Review focus

1. **A wake handing over the owner's messages from two threads, one answered by the agent's own post:** the closing
   reply goes to the other thread only. T4.
2. **A post moved twice, and moved back:** it is in one thread, and the threads it left no longer count it as their
   first, last or unread post. T3.
3. **The turn-end hook killed between two of its posts, then run again:** each post is on the board once. T10, T11.
4. **The owner typing the same words a program declared, or the same words twice:** one declaration excludes one
   prompt, and each of his own is its own message. T4, T10.
5. **A member redefined under another effort, or removed, with old threads:** its threads are still listed, with the
   stamps their posts were made with. T3, T7.

## Phase one: the rules

### T1: Records carry threads, fields, stamps and repeatable facts (P-THREAD, P-RECORDED, P-FILED, P-FINISHED)

**Files:** modify `src/records.mjs`, `src/ids.mjs`; create `src/post-fields.mjs`; tests `test/records.test.mjs`,
`test/post-fields.test.mjs`.

**Produces:**

- `newPost({ ..., thread?, fields?, stamp?, attachments?, filedBy?, recordedBy? })`: `thread` a `BoardId`, `stamp`
  `{ project?, effort? }`, `filedBy` one of `agent`, `default`, `unfiled`. `VERIFIED_BY` gains `recorded`, which a post
  has exactly where it has `recordedBy`. A given `thread` wins over the parent's; with neither, the post's own id.
- `postFields(value)`: a frozen map of short keys to short lines (`isShortLine`, `src/short-line.mjs`),
  and `question: { source, id }`; refuses `bad-field`
  for anything else, `project` and `effort` included. One exported bound each for keys, values and their count.
- `RECURRING_FACTS`: `filed` `{ about: post, thread }`, `placed` `{ about: thread, project?, effort? }`, `finished` and
  `reopened` `{ about: thread }`, each with `id`, `by` and `at`. `newRecurringFact({ id, fact, about, by, at, ... })`.
  `about` a thread is its first post's id. A `placed` fact with neither project nor effort is refused `bad-record`.

- [x] **Failing cases:** A34 `a post names its thread, else its parent's, else its own`; A35 `fields come back as given`
  and `a sender's project or effort is refused`; `a recorded post names its recorder, and no other post does`; `two
  filed facts about one post are two records, and one id is one record`; `a record made before these fields parses`.
- [x] **Run** `node --test test/records.test.mjs test/post-fields.test.mjs`, see them fail, implement, run green.
  **Commit.**

### T2: Grants say who a member is and whom a prefix covers (P-MEMBER, P-OWNER, P-RECORDED)

**Files:** modify `src/grants.mjs`, `src/member-id.mjs`; tests `test/grants.test.mjs`, `test/member-id.test.mjs`.

**Produces:**

- An entry takes `project`, `effort`, `role` (short lines), `files` (`{ "at": "<path>", "seen"?: "<path>" }`, both
  absolute) and the list `record`. `address` takes `<id>/*` beside ids: every member under `<id>`, not `<id>` itself.
- `MemberPrefix.parse(text)`, `prefix.covers(member)`; `mayPost` honours it; `mayRecord(grants, recorder, from)`;
  `memberFields(grants, member)` gives `{ project?, effort?, role? }`; `filesOf(grants, member)`.
- `addressable(grants, member)` gives the defined members it may address, in id order.
- `stampFor(grants, from, to)` gives the sender's project and effort, or the recipient's where the sender has neither.

- [x] **Failing cases:** A36 `a prefix covers members under it, at any depth, and not itself or a sibling that begins
  the same`; `a prefix in read or record is a fault`; A45 `a post is stamped from its sender, and from its recipient
  where its sender has no project or effort`; `two tables giving a member different fields define it in neither, and the
  fault names both`; `addressable lists defined members alone`.
- [x] **Run** both files, see them fail, implement, run green. **Commit.**

### T3: A thread is a function of its posts and facts (P-FILED, P-FINISHED, P-READ)

**Files:** create `src/threads.mjs`; test `test/threads.test.mjs`.

**Consumes:** T1's records. **Produces:**

- `currentThread(post, records)` gives a `BoardId`.
- `threadFor(member, { id, records })` gives `undefined` for a thread with no post from or to `member`, else `{ id,
  project?, effort?, first, last, lastFrom, unread, finished, filings, unfiled, participants }`: `unread` the count of
  posts to `member` with no read, `filings` the count of each `filedBy` among posts nobody has moved, `participants`
  the member included. `first` is the post the thread is named for while it is there, and gives the thread its project
  and effort until it is placed; once moved out, the earliest left. Posts between two others are not counted, since
  the member may not be shown them.
- `threadsTouched(record, { post, facts })` gives the ids of the threads a new record changes: for a `filed` fact, the
  one left and the one joined.

Posts and facts come in one list, in the order the board recorded them, and nothing is compared by time. A `placed`
fact holds whole: one naming only an effort leaves the thread no project.

- [x] **Failing cases:** A38, A39 and A46 as the design's criteria state them, a case per clause; `a post moved out and
  back counts once, where it is now`; `finished for one member is open for another`; `a thread whose agent is no longer
  defined keeps its stamps`.
- [x] **Run** `node --test test/threads.test.mjs`, see them fail, implement, run green. **Commit.**

### T4: Filing a turn (P-DOORS, A40)

**Files:** create `src/filing.mjs`; test `test/filing.test.mjs`.

**Produces:** `filing(turn)` gives `{ posts, declared }`: `declared` the declarations no prompt spent, and `posts` an
ordered list of `{ id, from: 'owner' | 'agent', thread, replyTo?, text, filedBy
}`, every id as text, where `turn` is:

```js
{ asked: [{ id, text } | { id, thread, answered }],  // the owner's messages, oldest first: typed, each with its
                                          // minted id, or sent from a reader and handed over this turn
  declared: ['text'],                     // what programs said they typed, not yet matched
  said: { reply: [ask], messages: { [id]: ask } },  // as `board ask` was given it, `new` and `none` included
  latest: { [thread]: id },               // the owner's latest message in each ask named
  reply: { text, ids: [id] } | undefined, // undefined where the turn was interrupted; an id for each ask, and one more
  ownerKnown: true }
```

- [x] **Failing cases:** a case for each row of the design's "Worked examples" and each turn A40 lists; `a declared
  text leaves out one prompt and not the next like it`; `an ask the agent answered itself gets no copy of the reply`.
- [x] **Run** `node --test test/filing.test.mjs`, see them fail, implement, run green. **Commit.**

### T5: Measure the launch prompt (P-DOORS)

- [x] For each harness, start an interactive session with its prompt on the command line, where it takes one, and
  record whether its own record marks the prompt as typed. Extend the notes in
  `~/.cache/agent-board-owner-threads/probe/<harness>/`. For Claude Code, also record what an Esc interrupt fires.
- [x] Journal each result and what it decides: a prompt marked as typed must be declared by whatever launches the
  session; one marked otherwise needs nothing. Bring it to the owner only if neither holds. **Commit.**

**Measured:** every harness marks a launch prompt as typed, so whatever launches a session with one declares it. Esc
in Claude Code fires no `Stop`: the turn's prompts stay in the turn record, and the next turn's end reads each
interrupted turn from the transcript and files it as a turn of its own, with no reply (T11).

Sessions run on a private terminal server, in scratch folders, on each harness's cheapest model. End them by the pid or
server recorded when they were started, never by a name pattern.

### T5a: Asides (P-FILED, P-DOORS, P-READ, A40, A43)

**Files:** modify `src/records.mjs`, `src/post-fields.mjs`, `src/filing.mjs`, `src/threads.mjs`; tests beside them.

**Produces:** `FILED_BY` gains `aside`. A post field `typed` holds the references of declarations, each `{ source, id
}`, checked as `question` is. `filing`'s turn takes `declared: [{ text, ref? }]` and `othersHandedOver: boolean`; a
silent reply with no message of the owner's is `aside` where a declaration was spent or `othersHandedOver`, with
`fields.typed` the spent declarations' references, and `unfiled` otherwise. `threadFor` gives `kind`: `'conversation'
| 'unfiled' | 'aside'`, in place of `unfiled`.

- [x] **Failing cases:** each new row of the design's "Worked examples" and each new turn A40 lists; `a thread of asides
  becomes a conversation when the owner writes in it`, `when a post is filed into it` and `when the agent posts to the
  owner in it itself`; `a thread mixing unfiled and aside replies is a conversation`; `a typed reference is refused as a
  bad question reference is`.
- [x] **Run** the four test files, see them fail, implement, run green; one break pass by hand. **Commit.**

**Built:** as above, and an aside names the latest `MAX_FIELDS` references its turn spent, as many as a post holds, so
a busy turn still posts its reply.

## Phase two: the board

### T6: The forwarder decides and both boards keep it (P-THREAD, P-RECORDED, P-FILED, P-FINISHED)

**Files:** modify `src/forwarder/requests.mjs`, `src/forwarder/decisions.mjs`, `src/adapter.mjs`, `src/forms.mjs`,
`src/subcommands.mjs`, `src/receiver/frame.mjs`, `src/forwarder/submission.mjs`, `src/board-form.mjs`; the local board's
record and views (`src/local/record-schema.mjs`, `record-rows.mjs`, `record-writes.mjs`, `record-reads.mjs`, `views.mjs`,
`view-publication.mjs`, `member-requests.mjs`); the NATS board's (`src/nats/subjects.mjs`, `permissions.mjs`,
`messages.mjs`, `record.mjs`); tests the units beside them, `test/support/places/threads-suite.mjs`.

**Consumes:** T1 to T3. **Produces:**

- A post request takes `thread`, `fields`, `filedBy` and `recordFrom`. `decidePost` stamps it (`stampFor`), refuses
  `unknown-thread` as the design says and `not-granted` for a `recordFrom` not granted or a recipient not the recorder,
  and records delivered and read with a recorded post. `samePost` compares every field a sender gives.
- Request kinds `file`, `place`, `finish` and `reopen`, rows of `KINDS`. Each is named as a read is, and its attempt id
  is its fact's id, so a retry is the same fact.
- `board post --thread <id> --field <key>=<value>... --question <source>:<id>`, `board file`, `board place`, `board
  finish`, `board reopen` as P-READ gives them. `show`, `posts`, `listen`, `facts` and the frame's header show what a
  post carries.

- [x] **Failing unit cases** in `test/forwarder-threads.test.mjs`: A34, A37, A38 and A46's refusals; `a thread between two
  others is refused as one the board does not hold`; `a post again under its id with another thread or field is refused
  id-reused`.
- [x] **Failing port cases**, both boards: one post with every new field read back whole; the second of two `filed`
  facts is the one read; one refusal of each new kind; a post's filings are given in the order made.
- [x] **Run**, see them fail, implement, run green. **Commit.**

### T7: `members` and addressing by prefix on both boards (P-MEMBER, A36, A45)

**Files:** `src/member-list.mjs` (the list, on both boards), `src/nats/member-lists.mjs` (its publishing), `src/adapter.mjs`,
`src/subcommands.mjs`, `src/grants.mjs`, both boards' adapters, and on NATS `layout.mjs`, `subjects.mjs`,
`permissions.mjs` and `forwarding.mjs`; tests `test/member-list.test.mjs`, `test/nats-permissions.test.mjs`,
`test/nats-subjects.test.mjs`, and `test/support/places/members-suite.mjs` beside the port suite.

**Produces:** port `members(reader)` gives `[{ id, project?, effort?, role?, files?, state, since? }]`, whom the reader may
address. On NATS the forwarder keeps one entry per reader, under a key only that reader's credential reads, and
rewrites it when the grants change. A message's address on NATS writes its recipient as one token, so what one sender
sent is one filter whoever it is to, and a prefix needs nothing of a credential: one filter for each id length was
measured at over three times what a credential may hold. A member its own prefix covers is listed, and one granted a
prefix that covers nobody yet counts as one that may post.

- [x] **Failing cases:** A36 and A45 on both boards; `a member's credential gets nothing … from another member's … list of
  whom it may address`, against a real server; the list and a post follow a change to the tables with no credential
  issued again.
- [x] **Run**, see them fail, implement, run green with `test/flows/grants-change.flow.mjs`. **Commit.**

### T8: `threads` and `thread` (P-READ, A38, A39, A43, A46)

**Files:** create a thread view per board beside its other published views; modify `src/adapter.mjs`,
`src/subcommands.mjs`, `src/local/publication.mjs`, `src/nats/forwarding.mjs`; tests the units beside them, the port
suite.

**Produces:** port `threads(reader, { open?, kinds?, project?, effort?, after?, limit? })` gives `{ threads, next?,
total? }`, the latest activity first. Every limit given applies, before paging; `kinds` is a set of `threadFor`'s
kinds, `conversation` and `unfiled` where it is not given. `total` is `{ threads, unread }`, on the first page of a listing limited to `open`:
how many threads match, and how many of them hold a post unread by the reader. `thread(reader, id)` gives its posts.

The forwarder publishes `threadFor` of every thread a recorded post was ever in, for each participant, as an entry whose
name says all a listing chooses, orders and counts by. A listing reads the names, and the texts of the entries it gives
alone, so its total comes from the names and no count is kept beside them. On a local board the entries are published
with the commit that records the change; on NATS a stream of their own holds them, published from the record's facts
from a place the forwarder keeps, so one that ends early leaves the rest to the next. Member state is added as the
read answers, never stored.

T3 orders a thread's posts and facts together, as a post after a `finished` fact reopens the thread. The NATS stream
gives that order. The local record numbers posts and facts apart, so two of them recorded in one commit have no order
between them: give both one sequence first, which changes `BOARD_FORM`'s written forms.

- [x] **Failing cases:** `a post and a finish recorded in one commit are given in the order decided`, on the local board, where alone one commit holds several decisions; A43 with agents of two efforts and no read grant; `limits combine`; `a listing with no kind
  given lists no aside, and its total counts none`; `a listing limited to open
  threads reads the text of no finished one, and its total comes from the names it already read`; `a
  listing follows a finish, a read, a placing, a move and a thread emptied`; `a
  listing reads one entry a thread however many posts it holds`; `a page goes on from the last and repeats none when nothing has
  changed`; `a forwarder killed before it published a move publishes it when the next one runs`.
- [x] **Run**, see them fail, implement, run green. **Commit.**

### T8a: A listen passes over what its member recorded (P-RECORDED)

Before T10, whose doors record what a session already had. A `take` chooses by acknowledgement alone, so on both boards
it hands a post recorded by its recipient to that recipient, observed at `193c575`. P-RECORDED settles such a post as it
is recorded. An ordinary post that was read and not acknowledged is still taken, as the port's contract says.

- [x] **Failing cases:** in the threads suite, on both boards, the case whose title says a recorded post `is never handed
  over` also takes with a listen and is given none; an ordinary post after it is the one taken. The rule itself, which
  posts are settled for a listen as they are recorded, is a unit case of a pure core that both boards ask.
- [x] **Contract:** the port's `take` and `board listen --help` say that a post its recipient recorded is not given.

### T9: Attachments, and the recorder's view (P-THREAD, A47)

**Files:** create `src/attachments.mjs`; modify `src/subcommands.mjs`, `src/recorder/rows.mjs`, `src/recorder/view.mjs`,
`src/recorder/spans.mjs`; tests `test/attachments.test.mjs`, `test/attach.integration.mjs`, the recorder's files.

**Produces:** `attachmentPlan({ post, files, paths })` gives `[{ copy: { from, to }, seen }]` or refuses
`no-attachments`; two files of one name get two names. `board post --attach <file>...` copies, then posts; a copy that
fails posts nothing. The view keeps thread, fields, stamps and the new facts; an old view is answered as never-silent
left it.

- [x] **Failing cases:** A47 in both its halves; `a file name cannot leave the member's folder`; `posting again under
  one id copies to the same place`; `the view puts a moved post in its current thread`; `the view keeps two facts of one
  kind about one post`, since until then a recorder that reads a fact from a post's log stops on it.
- [x] **Run**, see them fail, implement, run green with `test/flows/recorder.flow.mjs`. **Commit.**

## Phase two: the terminal

### T10: The turn record, `board ask` and `board typed` (P-TURN, P-DOORS)

**Files:** create `src/turn-record.mjs`; modify `src/subcommands.mjs` and each board's member-owned records; tests
`test/turn-record.test.mjs`, the port suite.

**Produces:** pure `withPrompt`, `withSaid`, `withDeclared`, `withTurnFiled` and `withoutPosted`, each `(record, ...)`
giving a new record, kept by compare-and-set as never-silent keeps a member's record. Prompts a turn did not use stay
for the next; asks kept are bounded. `board ask <thread|new|none> [--message <id>]` and `board typed [--ref <source>:<id>]`, each `--as
<member>`; the record keeps each declaration's reference, and whether the receiver handed over another member's
message in the turn. A turn's end is decided once: `withTurnFiled` runs `filing`, puts its posts in the record with their ids and
keeps the turn's id, all in one change, so an end run again changes nothing. Posting then makes each post and takes it out.
`board ask` records what it was given, a prompt's id and `new` included, since `filing` resolves both once it is known
who typed what. A declaration may be made before the session it is for has started.

- [x] **Failing cases:** `ids minted for a reply survive a second run of the turn's end`; `a declaration is spent by one
  prompt`; `board ask refuses a message the turn does not hold and a thread the board does not hold`; on both boards,
  `a prompt and a declaration written at once are both kept`.
- [x] **Run**, see them fail, implement, run green. **Commit.**

### T11: The doors for Claude Code and Codex (P-DOORS, A41, A42)

### T12: The doors for pi and agy (P-DOORS, A41, A42)

**Files, both:** modify `src/receiver/harness-rows.mjs` and each harness's built door; create `src/turn-door.mjs` (T11)
and one reader per harness under `src/turns/`; tests
`test/turns-<harness>.test.mjs`, `test/turn-door.test.mjs`, and `harnessFlow` for what only the real harness shows.

**Produces:** the door command `board-turn` (`src/receiver/turn-command.mjs`), run on a harness's prompt and turn-end
events. A row's `turns` names how the harness keeps its own record of its turns, and one reader per kind gives them as
`HarnessTurn`s. `src/turn-end.mjs` is the one rule over them, `src/turn-note.mjs` what the agent is told, and
`src/turn-door.mjs` waits for the end, files and posts. The sources are the design's P-DOORS table and facts F1 to F5.

- [x] **The turn's end is read outside the hook.** Claude Code writes `turn_duration` right after `stop_hook_summary`,
  once every `Stop` hook has ended, so a door waiting inside its own would wait for itself. Leaving it to
  the next event would hold the reply back while the session idles, which is when the owner waits for it.
- [x] **A turn begun by a renewal wake alone** is not filed; a case holds it.
- [x] **Measure first** (T11, T12): for Codex and agy, what their own record holds when another hook refuses a turn's
  end and when the turn then ends; for Claude Code, that `turn_duration` is written under every setting, and how the
  door can wait for it without holding the turn open. A harness that records no end goes to the owner before its door
  is built.
- [x] **A turn whose end no hook tells** is read from the harness's own record at the next turn's end and filed as a turn
  of its own, with no reply: Escape in Claude Code and agy, and a model error in Codex. Claude Code's `StopFailure`
  ends a turn with no reply. Codex ends an `Interrupt` hook after about three seconds, so what that door has not posted
  by then stays in the turn record for the next end.
- [x] **pi's editor after Escape** holds the board's own frame above what he types. Sent, it is a typed prompt holding a
  frame: the frame is the board's message and only the words beside it are his; with none, the prompt is not his.
- [x] **What agy's doors cannot say.** agy shows its user nothing a hook prints, so a filing the board refused is told to
  nobody. It stays in the turn record as above; `KNOWN_LIMITATIONS.md`'s entry on agy gains it.
- [x] **Recordings:** copy each probe's events, and the transcript entries a reader needs, into `test/recordings/`,
  with personal paths, names and ids replaced. They include a refused end followed by a real one, a Claude Code prompt
  typed during the final text, a Codex interrupt, a Claude Code interrupt followed by a turn that ends, and agy's
  `/compact`, which its transcript marks as typed and which is no message of the owner's.
- [x] **Failing cases:** A41 for each recording, over the harness's reader, the expected filing written by hand; `an end another hook refused posts
  nothing, and the end that follows posts its own reply once`; A42 for each harness; `a second
  run of the turn's end posts nothing twice`; `a board refusal leaves the harness's answer valid`; `without
  BOARD_MEMBER the door touches no board`.
- [x] **Run**, see them fail, implement, run green; `node --run build`, `node --run check:dist`. **Commit** per harness.

### T13: End to end (A43, A44)

- [x] **A flow,** `test/flows/owner-threads.flow.mjs`, on both boards and through the commands alone: the owner finds an
  agent with `members`, starts two asks, one wake hands both over, the agent answers each, one answer is moved, one
  thread finished and reopened by a later message, and `threads` shows each step.
- [x] **One case in `harnessFlow`,** run by every harness's flow in the full gate, as A44 states, with its model scripted
  to run `board ask`. One a harness cannot pass is fixed here or goes
  to the owner; it is never a residual.
- [x] **Run** both, see each fail against a deliberate break, then green. **Commit.**

### T14: The documents

- [x] **README:** threads for someone running a board and for someone writing a reader: the owner's member, a member's
  fields and files folder, starting and answering an ask, `board heartbeat` while a reader runs, the terminal doors, and
  `board typed` for programs that type into a terminal. Every new command form and grants key.
- [x] **`HARNESSES.md`:** per harness, where a prompt's origin, the closing reply and per-turn context come from, and
  these as requirements on a new harness. `TESTING.md` gains the flow's row.
- [x] **Run** `node --run check:docs`; expect exit 0. **Commit.**

### T15: The record, last

- [x] **ROADMAP.md:** remove "The owner's conversations are threads on the board". In "A board shared by many projects"
  remove structured fields and addressing by prefix, keep reading by prefix and read-grant changes without a new NATS
  credential, name a reader of an effort's conversations as their consumer, and add that letting a finished group go
  keeps a thread its owner has not finished.
- [x] **EFFORTS.md** entry for `owner-threads`, prose on what it delivered and learned, linking design, plan and
  journal. **CHART.md** reviewed for `owner-threads`. The journal closed. Design and plan moved to `specs/done/`, links
  fixed. Per the record half of the ship procedure.
- [x] **Run** the quick gate and `node --run check:docs`; expect exit 0. **Commit**, and leave the branch ready to
  merge.
