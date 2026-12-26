# Retiring a member, and reading another member's inbox: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a member is retired by naming its successor in its grants entry, which refuses posts to it and returns what it
had not read, and a member lists its own inbox, or another's under a grant, with room on NATS for some two hundred.

**Architecture:** the grants core reads two new words of an entry. The forwarder's pass gains one step that writes a
`returned` fact for each unread message of a retired member, through a store each board provides, as the undeliverable
step does. An inbox is one new port operation over what both boards already publish. A NATS credential may be as long as a server
can be made to take, and issuing one proves that the server takes it.

**Tech stack:** Node 24 ESM, `node --test`, SQLite and NATS JetStream as they are used now. No new dependency.

**Spec:** [`2026-12-25-120857-retire-and-inbox-design.md`](2026-12-25-120857-retire-and-inbox-design.md). Its parts
(P-…) and criteria (A50 to A68) are named here and not restated.

**Journal:** [`journal.md`](../../efforts/2026-12-25-retire-and-inbox/journal.md).

## Implementation handoff

- **Branch:** `implement/retire-and-inbox`, merging into `main`. It left `main` at `3183df2`; the tasks are built on the
  merge of that, `34244b2`.
- **Order:** T1, T2, T3, T4, T5, T6, T7, T8, T9, T10, T11. T6 needs T1 and, for its NATS part, T5; T7 needs none; T8 needs T1
  and T7.
- **A board made from a commit of this branch** is discarded once a later task changes what is stored: T2 names the form
  once for the branch, and T4 and T6 change what it holds.
- **Gates:** `node --run quick-gate` on each task, and the integration files the task names. The full gate runs once, at
  the final commit.
- **Forms.** Two efforts that raise a form to the same number do not conflict, and a board of one would then be read by
  the other, so T2 names the board's form in words, and each merge of `main` checks both forms against what `main` holds.
- **`README.md` is held.** Where a user is told of this waits for the captain's answer. Until then a task adds to
  `README.md` only what `check:docs` refuses to pass without, which is the row of a new command's form, and says what it
  added. Every other `README.md` step below states what a reader must be told, and is done once the answer is here. The
  commands' own contracts, `KNOWN_LIMITATIONS.md`, `TECH_DEBT.md` and `TESTING.md` are not held.
- **What `main` brought after this plan was written,** each taken up in the task named:
  - A NATS address names its recipient in one token, so one sender's posts are one filter whoever they are to (T8).
  - A thread's entry counts what its member has not read (T4), and `board members` and a listing of threads give a
    member's state beside `board state` (T6).
  - A member records what its owner typed to it as a post from the owner to itself, delivered and read at once (T3).
  - A NATS pass steps past a fault of one step's own work through `steppedPast` in `src/nats/forwarding.mjs`, and
    publishes to each member whom it may address through `publishedLists` in `src/nats/member-lists.mjs` (T5, T6).
- **Where the build departed from a task's text,** the code and the journal hold, and the text below is as it was planned:
  the return step is a walk over asks (`returningPass`), so there is no `returnedFacts`, and the append for both of the
  forwarder's outcomes is in `src/local/outcome-commits.mjs` (T4); one part, `src/nats/published-keys.mjs`, publishes both
  whom each member may address and the retirements, in place of `publishedLists` and `retirementChanges`, and what a
  retirement means is said in `src/retirement.mjs` (T6).

## Global constraints

- Tests follow `TESTING.md` and its fixtures; give any subagent that writes or reviews tests that instruction, naming the
  file. Rules are unit cases of a core. A port-suite case shows only that a board gives the core what it decides from.
- Each case is seen failing before its code. One break pass by hand at a task's end covers any case that was not. A case
  that proves a criterion carries its id in its title.
- Every command and answer explains itself: a new command's contract is its row in `src/subcommands.mjs`.
- No core asks which harness it serves; no harness's door changes here.
- A source file is at most 400 lines. No other project's name appears in the repository.
- After a change under `bin/`, `src/` or `plugins/`, run `node --run build` and commit `dist/` with it.

## Review focus

1. **A successor misspelled in a live table:** nothing is returned, and the forwarder names the fault. T1.
2. **A message read as its member is retired:** the read stands, alone or beside the return, never replaced. T4, T5.
3. **A forwarder killed between writing a return and taking the message off the unread list (NATS):** the next pass takes
   it off and writes nothing more. T5.
4. **A member retired while its session runs:** its receiver keeps waiting without an error, is handed nothing returned,
   and its reads and posts are taken. T4, T5.
5. **A message returned while a receiver gathers its wake, or by a forwarder that stopped before it took the message off
   the list, the retirement then undone:** it is neither handed over nor counted. T4, T5.
6. **A coordinator that retired its agent to itself, and posts to it or reads what became of its message:** it is told
   it is the successor, not to write to itself. T1.
7. **An inbox read by a coordinator whose credential predates the grant (NATS):** refused `not-granted` in the board's
   words, never an empty list. T9.
8. **A server still set to the 64 KiB line (NATS):** its members' credentials that fit go on connecting, and issuing a
   longer one says which setting to change. T7.

---

### T1: The grants say who is retired and whose inbox may be read (P-ENTRY, A50, A56)

**Files:** create `src/retirement.mjs`; modify `src/grants.mjs`; tests `test/retirement.test.mjs`,
`test/grants.test.mjs`, `test/message-shown.test.mjs`.

**Produces:**

- An entry takes `retiredTo` (one member id) and the list `inbox`. `Permissions` gains `mayReadInbox: Set<string>`.
- `retirementsOf(stated: { table: string, member: string, successor: string }[], defined: Set<string>) -> { successors:
  Map<string, string>, faults: GrantsFault[] }` in `src/retirement.mjs`: each retired member with its last successor. A
  member not in `defined` is neither retired nor followed through, and its statement is no second fault. A fault's
  `members` is `[]`, since the members keep their grants.
- `whereToWriteInstead(retired: MemberId, successor: MemberId) -> string` in `src/retirement.mjs`: `<successor> takes the
  place of <retired>: any other member writes to <successor> instead, which takes a grant to address it`. The refusal and
  both `means` are built on it.
- In `src/grants.mjs`: `Grants` gains `retired: Map<string, MemberId>`; `successorOf(grants, member) -> MemberId |
  undefined`; `retiredMembers(grants) -> { member: MemberId, successor: MemberId }[]`; `mayReadInbox(grants, reader,
  whose) -> boolean`, true for a defined member's own; and `mayShow` true also where `mayReadInbox(grants, reader, to)`.

- [x] **Failing cases,** in `test/retirement.test.mjs`, over `a`, `b`, `c` defined:
  - `A50 a member is retired to the successor its entry names, and a chain to the last one`: `a→b, b→c` gives
    `{ a: 'c', b: 'c' }` and no fault.
  - `A50 a successor no table defines retires nobody whose chain meets it`: `a→b, b→x` gives no successors, and faults
    naming `a` and `b`, one each.
  - `A50 a chain that comes back to itself retires nobody on it or leading to it`: `a→b, b→a, c→a`, and `a→a`.
  - `A50 a chain that meets a member whose tables disagree retires nobody on it`: `a→b, b→c, b→d` gives no successors,
    and a fault for `a` as for `b`.
  - `A50 tables that name different successors for one member retire it by neither, and one fault names both`; the same
    successor in two tables is no fault.
  - `A50 a member no table defines is not retired, whatever a table says of its successor`.
  - `A51 the advice names the successor's place, and sends only other members to write to it`.
- [x] **Failing cases,** in `test/grants.test.mjs`: `A50 a faulty retirement leaves the member's address, read and inbox
  as they were`; `a member several tables define has the union of its inbox lists`; `an inbox grant naming a member no
  table defines is a fault`; `A56 a member reads its own inbox without a grant, another's only under one, and an
  undefined member reads none`; `a retiredTo that is not a member id refuses its table`; `A50 a member
  whose tables give it different users is not retired`; `A50 a table refused whole states no retirement, and another's stands`.
- [x] **Failing case,** in `test/message-shown.test.mjs`: `A56 an inbox grant shows a message to its recipient's reader,
  and does not let that reader mark it read`: `isShownTo` is true and `refuseMarkUnlessRecipient` throws `not-granted`.
- [x] **Run** `node --test test/retirement.test.mjs test/grants.test.mjs test/message-shown.test.mjs`; see them fail;
  implement; run green, then the quick gate. **Commit.**

### T2: A returned fact, and the order of outcomes (P-RETURNED, P-FORM, A52, A59, A60)

**Files:** create `src/outcomes.mjs`; modify `src/adapter.mjs` (what `facts` resolves to), `src/records.mjs`, `src/board-form.mjs`, `src/nats/undeliverable.mjs`, `src/local/undeliverable.mjs`,
`src/unreadable.mjs`, `src/recorder/view.mjs`, `src/recorder/rows.mjs`, `src/recorder/spans.mjs`,
`src/subcommands.mjs` (what `facts` prints), `README.md` (its row, the paragraph on a message's outcome, and the
recorder's list of kinds and of what a span carries); tests `test/records.test.mjs`,
`test/recorder-rows.test.mjs`, `test/recorder-spans.test.mjs`, `test/recorder-view.integration.mjs`,
`test/flows/could-not-deliver.flow.mjs`, and the tests that hold the stored forms.

**Produces:**

- `FACTS.returned`: `{ fields: { successor: 'text' }, means }`. `newFact({ fact: 'returned', about, by, at, successor })`
  takes and gives `successor` as a `MemberId`, and refuses text that is none, `bad-member`.
- `meaningOfReturned(member, successor) -> string`, which says: the member was retired while the board held no
  read of this message, though one that only listens may have handled it, so ask before giving the work out again; T1's
  `whereToWriteInstead`; the text stays, `board show` gives it; a session already handed it may still read it, and a read
  recorded later means it was read after all.
- `src/outcomes.mjs`, which takes the outcomes out of `src/records.mjs`, near its 400 lines, its importers with them: one table of outcomes in rank
  order, from which the rest derive: `read` (written by the recipient, leaves the inbox's
  unread), `returned` (by the forwarder, leaves it), `undeliverable` (by the forwarder, stays). `OUTCOME_KINDS` and
  `outcomeOf` keep their meaning. `isUnread(facts) -> boolean`. `mayRecordOutcome(kind, facts) -> boolean`: whether
  neither `kind` nor a kind that outranks it is held. `RECIPIENTS_OUTCOME`, the one kind the forwarder does not decide.
- `outcomesOutranking` is removed. The local append writes where `mayRecordOutcome` holds. The NATS append expects the
  subject of `RECIPIENTS_OUTCOME` empty, and its guard throws where the recipient writes more than one kind.
- `factAnswer(fact, { isOutcome: boolean })` gives `means` only for the outcome, and `heldFacts` in `src/unreadable.mjs`
  says which that is from the kinds held, reading none.
- `CARRIED_FIELDS` gains `successor`, given as text as the others are, which the recorder's row and the span attribute `board.fact.successor` follow. The
  view names a fact's columns by hand, in its schema, its insert and what applies a row, so each gains it.
  `VIEW_FORM` is `4`, and `BOARD_FORM` is `'7-returned'`.

- [x] **Failing cases,** in `test/records.test.mjs`: `A52 a message's outcome is read, then returned, then
  undeliverable`, over every subset of the three; `A52 no outcome is recorded over itself or one that outranks it`:
  `mayRecordOutcome('returned', { undeliverable })` is true, and false beside `read` or `returned`; `a message is unread
  until it is read or returned, and an undeliverable one is unread`; `a returned fact round-trips with its successor, and
  is refused without one`; `a returned fact's answer names the successor and what it means`; `A52 only a message's outcome
  says what to do`: undeliverable beside returned, returned beside read, and undeliverable beside read each keep their
  fields and lose their `means`.
- [x] **Failing cases,** in the recorder's files: `A59 a returned fact's row, view and span carry its successor`; `A60 a
  view of form 3 is refused bad-view and left as it is`. In `test/local-folder-form.test.mjs`, the case that
  refuses another form takes `'6'` among its forms, and A60 in its title; the NATS board's
  refusal of another form stands in `test/nats-provision.integration.mjs`.
- [x] **Update** A24 in `test/flows/could-not-deliver.flow.mjs`: after the read, the undeliverable fact is the earlier one
  without its `means`.
- [x] **Update by hand** the held forms the failures name: `test/nats-record-form.test.mjs` (with a returned record),
  `test/stored-records-form.test.mjs` and `test/local-board-form.integration.mjs`.
- [x] **Run** `node --test test/records.test.mjs test/recorder-rows.test.mjs test/recorder-spans.test.mjs
  test/nats-record-form.test.mjs test/stored-records-form.test.mjs test/recorder-view.integration.mjs
  test/local-board-form.integration.mjs test/local-folder-form.test.mjs`; fail, implement, green; `node --run
  check:docs`. **Build,** then `BOARD_COMMANDS_FROM=dist node --test test/flows/could-not-deliver.flow.mjs`. **Commit.**

### T3: A post to a retired member is refused (P-REFUSED, A51)

**Files:** modify `src/forwarder/decisions.mjs`, `src/addressing.mjs`, `src/subcommands.mjs` (the `retired` refusal of
`post`), `README.md` (its row for `board post`); tests `test/forwarder.test.mjs`, `test/addressing.test.mjs`.

**Consumes:** T1's `successorOf`. **Produces:** `refuseWhereRetired(to: MemberId, successor: MemberId | undefined)` in
`src/addressing.mjs`, throwing `retired` with the reason `<to> is retired and takes no posts; ` and then
T1's `whereToWriteInstead`. `checkPost` asks it only where the board holds nothing under the id, and only of a post
sent to another: one a member records for its owner is read as it is recorded, so it never waits for the member.

- [x] **Failing cases,** in `test/forwarder.test.mjs`: `A51 a post to a retired member is refused retired, naming its
  successor`; `A51 a sender that may not address a retired member is refused not-granted, and told nothing of the
  retirement`: the reason holds neither `retired` nor the successor; `A51 a recorded post asked for again after its
  recipient was retired is settled`; `A51 a recorded post whose text cannot be read is told so when
  asked for again, its recipient retired or not`; `a reply to a retired member is refused, and records nothing about its parent`; `a
  retired member's own post and read, and what it records from its owner, are decided as any member's`.
- [x] **Run** `node --test test/forwarder.test.mjs test/addressing.test.mjs`; fail, implement, green; `node --run
  check:docs`. **Build. Commit.**

### T4: The forwarder returns a retired member's messages, on the local board (P-RETURNED, A53, A54, A68)

**Files:** create `src/forwarder/returning.mjs`, `src/local/returning.mjs`, `test/support/places/returned-suite.mjs`;
modify `src/local/forwarding.mjs`, `src/local/undeliverable.mjs`, `src/local/record-schema.mjs`,
`src/local/record-reads.mjs`, `src/local/wake-records.mjs` (`readAmong`), `src/receiver/receiver-walk.mjs`
(`isReadAsFarAsKnown`), `src/subcommands.mjs` and `README.md` (`listen` gives a message whatever became of it, returned
included, and one it gave stays unread until its caller marks it read), `TESTING.md` (its
fixture table); tests `test/returning.test.mjs`, `test/receiver-wakes.test.mjs`,
`test/support/places/local/decided-records.mjs`, `test/board-port-local.integration.mjs`,
`test/local-forwarder-idle.integration.mjs`; and `src/adapter.mjs`, `src/wake-record.mjs` (their
contracts say only a read takes a message off the unread), `TECH_DEBT.md`, `src/forwarder/run.mjs`, `src/forwarder/undeliverable-pass.mjs`.

**Consumes:** T1's `retiredMembers`; T2's records. **Produces:**

- In `src/forwarder/returning.mjs`: `returnedFacts({ unread: { id: BoardId, to: MemberId }[], successor: MemberId, now:
  string }) -> Fact[]`, and `returnedToSenders(store, { grants, settled, now: string, progressed }) -> Promise<number>`, how many
  it wrote: it asks the store once for the unread messages of the members `settled` says are to be looked at, and not at
  all where there are none, appends each member's returns in turn, and settles the member. `now` is the pass's time.
- `settledRetirements()` in the same module, held for the run beside the awaited messages: `toLookAt(retired: { member,
  successor }[])`, those not settled with that successor, forgetting any member no longer retired; `settle({ member,
  successor })`; and `posted(to: MemberId)`, which unsettles one. `awaitedMessages` in
  `src/forwarder/undeliverable-pass.mjs` calls `posted` for each message `postedSince` gives it.
- The last look (`lookForRequests` in `src/local/forwarding.mjs`, renamed for what it then looks for, with the contract
  of `look()` in `src/forwarder/run.mjs`) also answers true where `toLookAt` gives any member. The window between the look
  and the exit stays, as for requests, and its `TECH_DEBT.md` entry says it holds for a table's change too.
- `ReturnStore`: `unreadOf(members: MemberId[], progressed) -> Promise<{ id, to, ... }[]>`, which calls `progressed` after each ask of
  the board that the messages' number makes grow, and `append(decided: { fact, message }[], progressed)
  -> Promise<number>`, which writes a fact only where no read of its message is held, and
  leaves no message whose fact it wrote, or whose read is held, on the member's unread list. A fact the board cannot take
  is said, and its message stays unread.
- `appendOutcomes(record, facts, sayFault)` in `src/local/undeliverable.mjs`, in place of `appendUndeliverable`, for
  either of the forwarder's kinds. The store's `append` gives it at most 500 facts at a
  time, each a commit, and calls `progressed` between them, so a long mailbox does not hold the forwarder past its lease.
- A thread's `unread` in `src/threads.mjs` counts the posts to its member for which `isUnread` holds, and what the local
  board reads of a thread (`OF_THREADS` in `src/local/record-threads.mjs`) includes the returned fact.
- `readAmong`, which asks for the returned fact beside the post and the read, drops a hand-over, and `isReadAsFarAsKnown` leaves a message out of a wake, where `isUnread` is false of its
  facts. Both are renamed for that.

The record keeps a returned message off the member's unread list by the trigger that does so for a read: a `returned` fact
sets `read_in` where it is null, and leaves `acknowledged_in` alone. Rename `read_in` for what it then holds, the commit at which
the message left the unread, in the tests that read the column too. The step runs in `forwardOnce` after the first publication and before the undeliverable
step, and the pass publishes again where either wrote.

- [x] **Failing cases,** in `test/returning.test.mjs`: `A53 each unread message of a retired member is returned, by the
  member, to its successor`, over `returnedFacts`; `no message gives no fact`; `A68 a settled retirement is not looked at again,
  until its successor changes, a message to its member is posted, or it is undone and made again`, over
  `settledRetirements`.
- [x] **Failing case,** in `test/local-forwarder-idle.integration.mjs`: `a forwarder ending idle whose last look finds a
  member retired since its last pass takes its record again and returns its messages`, the table changed as the look
  begins.
- [x] **Failing case,** in `test/threads.test.mjs`: `A54 a returned message is not counted among a thread's unread`; and in
  the returned suite, `A54 a listing of threads counts a returned message as not unread`.
- [x] **Failing case,** in `test/receiver-wakes.test.mjs`: `A54 a message returned after it was gathered is left out of
  the wake`.
- [x] **Failing cases,** in the returned suite, run on the local board here and on NATS by T5:
  - `A53 a pass returns what a retired member had not read, an undeliverable message among them, and leaves a read one`:
    three messages, and one to a member that is not
    retired, the table changed, and `facts` awaited; the last is still unread and holds `delivered` alone; then `returned.successor` is the successor on two, and the
    third holds `delivered` and `read` alone; and a further whole pass changes none of them.
  - `A52 a return decided before its message was read and appended after the read is not written`.
  - `A52 a read recorded after a return stands beside it`.
  - `A54 a returned message is not waiting or handed over, while a later one is once the member is no longer retired`: three
    returned, the retirement undone, a whole pass waited for (`afterAPass`), then one posted; `unreadCount` is 1 and
    `nextUnread` gives the later one.
  - `a message is listened to once, whether it was returned or not`: `take` gives a returned message, then the next.
  - `A54 a wake record drops a returned message`: handed to a run, then returned, then gone after the next change.
  - `A54 a returned message is shown whole to its sender's reader and to its recipient`.
- [x] **Run** `node --test test/returning.test.mjs test/receiver-wakes.test.mjs test/board-port-local.integration.mjs`; fail, implement, green; then
  `node --test "test/local-*.integration.mjs"`. **Build. Commit.**

### T5: The same on NATS (P-RETURNED, A53, A54, A65, A66, A67)

**Files:** create `src/nats/returning.mjs`; modify `src/nats/undeliverable.mjs`, `src/nats/forwarding.mjs`,
`src/nats/permissions.mjs` (the forwarder may remove unread entries and list them),
`src/nats/unread-walk.mjs`, `src/nats/unread.mjs`, `src/nats/stream-views.mjs`, `src/nats/board-client.mjs`,
`TECH_DEBT.md`, `TESTING.md` (its real-system cases),
`src/nats/layout.mjs`'s contract; tests `test/nats-returning.test.mjs`,
`test/nats-unread.test.mjs`, `test/nats-undeliverable.test.mjs`, `test/nats-permissions.test.mjs`,
`test/nats-forwarding.test.mjs`, `test/nats-member-operations.integration.mjs`,
`test/support/places/nats/decided-records.mjs`, `test/board-port-nats.integration.mjs`.

**Consumes:** T4's `returnedToSenders`, `ReturnStore` and suite. **Produces:** `natsReturnStore(client, sayFault)`;
`appendOutcome(client, { fact, address }) -> Promise<boolean>` in `src/nats/undeliverable.mjs`, used by both steps;
and two options of `listing` in `src/nats/stream-views.mjs`: more than one filter, and `headersOnly`, which gives each
message's address and its size, from the `Nats-Msg-Size` header or, where that cannot be read, `MAX_PAYLOAD_BYTES`, and
not its text. T9 uses the second. `following` takes
`headersOnly` too, and the member's look at its unread entries and `liveAddresses` ask with it, since they use an entry's
key and place alone.

`decidedUnder` walks the waiting requests of the whole stream, as `issuedMembers` walks its bucket: `client.first(REQUESTS,
'req.>', seq)` from the start up to the last request that waited as the pass began, which gives each once, oldest first.
That last one is asked for first, of the stream's leader (`STREAM.MSG.GET` with `last_by_subj`, which the forwarder may
already ask), and where there is none the pass has nothing to decide. So members that go on writing do not keep a pass
from ending, and a request that stays in its slot, as a deferred one does, holds up no other. A request's owner is the member
whose digest its subject names (`SUBJECTS.requestOwner(subject) -> string`, the digest), among those `membersToDecide`
gives; one of no such member is passed over, as it is not looked at now. `requestsOf` goes. The existing cases on one
member's slots that cannot be read become cases on the walk: a request that cannot be read holds up no other. Where the
server leaves a step of the walk unanswered, that is said, what was decided is kept, the pass's later steps run, and the
next pass walks from the start.

`append` writes the fact, then removes the message's unread entry whether or not the write was taken, since either way a
read or a return is held. An entry whose key names no message is said and passed. `take` does not change. The unread walk settles, and the count leaves out, an entry whose read or return is held, so an entry
left behind is never handed over, whether or not its member is still retired. In `forwardOnce` each of the two steps meets a fault as the undeliverable step does
now (`stepFaultComesTo`): one of the board's own work is said, and the other step still runs; one the server or the
connection raised ends the pass, and the forwarder's supervisor starts it again. Whether an entry's message is read or returned is asked in
two requests made together; `TECH_DEBT.md`'s "On NATS, counting a member's waiting messages costs one request per unread
entry" is corrected to two. The store's `unreadOf` is one such listing of the retired members' entries, through
one consumer over the filters of those to be looked at, under the name of its own the client gives each listing where its
user has none, which the forwarder's permissions admit on the `unread` bucket. `TECH_DEBT.md`'s "On NATS, an idle board
still asks the server a few times a second" is corrected: a forwarder asks once a pass for waiting requests, whatever
the members. A run that starts lists all retired members at once, which took the server about 4 ms for 200 of them and
65 ms for 1,000.

- [x] **Failing cases,** in `test/nats-returning.test.mjs`, over the wire's stand-in: `returning a member's messages
  reports progress after each, however many there are`; `A65 the unread entries of all retired members
  are one listing, which asks for no message's text, and none is made where every one is settled`; `a fault of the board's own work in returning is said, and the undeliverable step
  still runs`, over the pass's steps after its requests, which `src/nats/forwarding.mjs` exports for it as it does
  `decidedUnder`. In `test/nats-unread.test.mjs`: `A54 a returned message's entry is settled by the walk, and handed to
  nobody`. In `test/nats-forwarding.test.mjs`: `A66 a pass asks once for waiting requests where
  there are none, however many the members`; `A66 a pass decides every request that waited as it began, oldest first, past
  any that stay in their slots, and none written since`.
- [x] **Failing real-system case,** in `test/nats-member-operations.integration.mjs`: `A67 a member with more unread than
  the server keeps waiting for a connection is handed its oldest message`: eighty posts of 1 MiB, in a fixture A65 shares.
- [x] **Failing cases,** in `test/board-port-nats.integration.mjs`, the return recorded as `recordedAsDecided` does, which
  leaves the entry: `A54 a returned message whose entry was left behind is neither counted nor handed over, its member not
  retired`; `A53 the next forwarder's first pass takes a retired member's left entry off the list`; `A68 a message another forwarder
  recorded for a member after its retirement was settled is returned`.
- [x] **Failing case,** in `test/nats-permissions.test.mjs`: `the forwarder removes unread entries, and writes no other
  key of a member's`. The existing case that a forwarder holds no `$KV.unread` subject changes with it.
- [x] **Run** `node --test test/nats-returning.test.mjs test/nats-unread.test.mjs test/nats-permissions.test.mjs test/nats-undeliverable.test.mjs
  test/nats-forwarding.test.mjs test/nats-member-operations.integration.mjs test/board-port-nats.integration.mjs`; fail,
  implement, green. **Build. Commit.**

### T6: `state`, `present` and `heartbeat` say a member is retired (P-SAID, A55)

**Files:** create `src/nats/retirements.mjs`; modify `src/adapter.mjs`, `src/local/adapter.mjs`, `src/nats/adapter.mjs`,
`src/nats/layout.mjs` (bucket `retired`), `src/nats/permissions.mjs`, `src/nats/forwarding.mjs`, `src/records.mjs`,
`src/member-state.mjs`, `src/subcommands.mjs`, `src/receiver/commands.mjs` (the `board-state` door, which answers as
`board state` does, through the same function), `README.md`; tests `test/member-state.test.mjs`,
`test/nats-retirements.test.mjs`, `test/nats-permissions.test.mjs`, T4's `test/support/places/returned-suite.mjs`,
`test/nats-member-operations.integration.mjs` (which holds that every port operation is exercised).

**Consumes:** T1's `successorOf` and `retiredMembers`. **Produces:**

- The port operation `successorOf(member) -> Promise<MemberId | undefined>`, for any caller.
- `withRetirement(answer, { member, successor })` in `src/member-state.mjs`: the answer as it is without a successor, otherwise with
  `retiredTo` and `means` in place of any it had. `meaningOfRetirement(member, successor)` in `src/records.mjs` says: the member
  is retired, a post to it is refused, what it had not read is returned to its senders, and T1's `whereToWriteInstead`.
- `withStates` in `src/member-list.mjs` asks for each member's successor beside its state and gives `retiredTo` where there
  is one, so `board members` and the participants of a listing of threads say it alike; `statesSaid` leaves a retired
  member's state out and gives once, under `retired`, what being retired means and that each names its successor.
- `retirementChanges({ stated: Map<string, string>, published: Map<string, string> }) -> [string, string][]`, the keys to
  write with their values, an undone retirement's being empty, in `src/nats/retirements.mjs`, with what reads the bucket from where the run last read it, as
  `issuedMembers` in `src/nats/forwarding.mjs` does, reporting progress as it reads.

`publishedLists` in `src/nats/member-lists.mjs` already keeps a bucket equal to the tables over a run's passes: it reads what
is held before the tables are read, and writes on the revision it read, so a paused forwarder never puts an older value in
the place of a newer one. A retirement is published with the same guarantee, through that part made to serve both rather
than a second one beside it; `retirementChanges` is then what this bucket is to hold.

The key is the member's, as in `presence`, and the value the successor's id, or empty. No key is removed, since a removal's
marker lapses and a forwarder reading on from its place would miss it. The pass publishes once its requests are decided and before it returns messages, so a slow or failing write holds up no
request. A fault in it is met as one in returning is. A member's credential may get any key of the
bucket and write none; the forwarder may write them all.

- [x] **Failing cases:** in `test/member-list.test.mjs`, `A55 a retired member is listed with its successor, and what its state
  means is not said for it`; in `test/member-state.test.mjs`, `A55 a retired member's state, presence and heartbeat name its
  successor and say to write to it, whatever its session is doing`, over a working, a deaf and an absent one; in
  `test/nats-retirements.test.mjs`, `what is published is made equal to the tables`: a new, a changed, an undone and an
  unchanged retirement, and one another forwarder undid; `a fault of the board's own work in publishing is said, and the messages are returned`; in `test/nats-permissions.test.mjs`, `a member looks up any retirement and writes none`; in the
  returned suite, since the port suite is at its 400 lines, `A55 a member's successor is given to any member while the table names it, and not once it does not`.
- [x] **Run** those files and `test/board-port-local.integration.mjs`, `test/board-port-nats.integration.mjs`,
  `test/nats-provision.integration.mjs`, `test/nats-member-operations.integration.mjs`; fail, implement, green; `node --run
  check:docs`. **Build. Commit.**

### T7: A credential as long as a server can take, proven as it is issued (P-ROOM, A62, A63, A64)

**Files:** modify `src/nats/layout.mjs`, `src/nats/credential.mjs`, `src/nats/installation.mjs`,
`src/nats/messages.mjs`, `src/nats/record.mjs`, `src/subcommands.mjs` (what `issue` does and refuses), `README.md` (setting up a NATS server), `TESTING.md` (its real-system cases and the
server fixture's row), `TECH_DEBT.md`, `test/support/places/nats/server.mjs`; tests `test/nats-credential.test.mjs`,
`test/nats-messages.test.mjs`, `test/nats-connection.integration.mjs`, `test/nats-doors.integration.mjs`.

**Produces:**

- `MAX_CONTROL_LINE_BYTES` is `1024 * 1024`. `MAX_CREDENTIAL_BYTES` stays 4 KiB below it, and its contract gains the
  second bound: a server refuses a credential over 1 MiB whatever its line.
- `mintCredential` also gives `bytes`, its JWT's length.
- `refusalOfAnIssued(error, { member: MemberId, bytes: number }) -> unknown` in `src/nats/credential.mjs`: a `no-board`
  refusal becomes one of the same code that says only what is known: the server was reached, the connection with the
  member's new credential of `bytes` bytes did not come about, and what was seen. It then says what to do: where the
  server's `max_control_line` is under `bytes` and 4 KiB more, which it gives as a number, raise it to at least that, at
  most `MAX_CONTROL_LINE_BYTES` being ever needed, and reload the server's configuration;
  where the server says the login took too long, raise its `authorization` timeout; otherwise issue again once the server
  takes connections. Any other error is given back as it is.
- `issue` mints, records the user key, connects once with the credential through `connectWith`, closes, and only then
  answers. Recording comes first, so whatever was ever usable can be revoked, and so a server out of reach is
  refused before the credential is tried.
- `readableMessage` asks under every filter at once and takes the first, in the filters' order, that holds the message.
  `postAmong` in `src/nats/record.mjs`, which looks the same way where a message's index is damaged, does so too, so it
  does not hold the forwarder past its lease.
- `natsServerPerFile({ line })` and `startedServer({ line })`: the server's `max_control_line`,
  `MAX_CONTROL_LINE_BYTES` by default.

- [x] **Failing cases,** in `test/nats-credential.test.mjs`: `A63 a credential the server did not take is refused with its
  length and the setting that bounds it`, over a `no-board` refusal, with the length in the reason and the setting only as a condition on
  that length;
  `a refusal of an issued credential for any other cause is given back as it is`, over `not-granted` and an error that is
  no refusal.
- [x] **Failing case,** in `test/nats-messages.test.mjs`, over the wire's stand-in, which answers nothing until every filter
  has been asked: `A64 a message is looked for under every filter at once, and the first that holds it is given`; the same
  over `postAmong`, through what the forwarder reads.
- [x] **Update** the case that a credential longer than a server's line is refused `too-large`: its reader reads and
  addresses 1,400 members where it had 600, which now fit.
- [x] **Failing real-system cases.** In `test/nats-connection.integration.mjs`: `A62 the server takes a credential as long
  as the issuer mints` (the fixture's server waits longer for a login than NATS's 2 seconds, so the case shows the length
  is taken and nothing of the time): `mintUser` with subjects added until the credential is within 1 KiB of `MAX_CREDENTIAL_BYTES`,
  which then connects. In `test/nats-doors.integration.mjs`, on a server with a line of 64 KiB, as the board asked
  for before: `A63 issuing a credential longer than the server's line prints none and says which setting to raise, while a
  shorter one is issued`, for a member that reads and addresses 150 others, and for one of those. The server's end of the connection arrives as its own words or as a reset, so the case asserts the
  code, the setting and the length, never the server's text.
- [ ] **README,** in setting up a NATS server: `max_control_line` of 1 MiB; that an installation with a shorter line sets
  it and reloads the server's configuration (`nats-server --signal reload`), which ends no connection, before it issues
  credentials; that a shorter line does where every credential is 4 KiB shorter than it, and `board issue` says when not; what the line lets a client that has not logged in hold, for every account on the server; and so to bound
  `max_connections` by the server's memory, leaving room for each member's receiver and commands, the forwarder,
  recorders and the server's other accounts, since a reload that lowers it closes connections; to let only trusted
  networks reach it; and that a member on a slow link with a long credential needs a longer `authorization` timeout.
- [x] **TECH_DEBT:** "On NATS, a recorder's credential reads at most about thirty members" is rewritten to what then holds.
  A credential is bounded at 1 MiB by the server itself: a recorder reads at most 763 members with 14-character ids, and
  a member that may post 1,379, measured as the entry says. What stays owed is the design's cost of a long line, before
  login and for each connection. It is revisited with grants by prefix or group, which shorten the credential and let the
  line come down. It gives the design's cost of a listing too, and says that a recorder of hundreds of members takes
  seconds a pass, so 763 is what fits and not what serves. The entry after it, on a watching recorder's consumers, says "The member limit above bounds N", which
  now bounds little: it says so, with the same cost.
- [x] **Run** `node --test test/nats-credential.test.mjs test/nats-messages.test.mjs test/nats-connection.integration.mjs
  test/nats-doors.integration.mjs`; fail, implement, green; `node --run check:docs`. **Build. Commit.**

### T8: A NATS credential carries its inbox grants (P-INBOX, A58)

**Files:** modify `src/nats/permissions.mjs`; tests `test/nats-permissions.test.mjs`,
`test/nats-server-permissions.integration.mjs`.

**Consumes:** T1's `mayReadInbox`, T7's limit. **Produces:**

- For each other member whose inbox it may read, a credential gets that member's posts and facts by recipient, and lists
  its posts and its unread entries. Every member lists the posts to itself, as one that posts to nobody does now. The
  facts are listed only by a member that posts to nobody, whose `records` read every filter it may get. Each is listed under all of the member's view names, as every listing is, so `listing` and `following`
  do not change. The existing case that a reader that may post lists no facts and no posts to it changes: it lists the
  posts to it, and still no facts.
- `inboxFilters(permissions, reader, whose) -> { posts, facts, unread } | undefined`, undefined where the credential does not
  carry them.
- `postFiltersUnder` gains the same posts, so the forwarder's look-up of a message follows the grant.

- [x] **Failing cases,** in `test/nats-permissions.test.mjs`: `A58 an inbox grant lets a member get and list one member's
  messages and unread entries and get its facts, and nothing of another's`; `A58 a coordinator of a 28-character id with 200 agents of
  47-character ids, read and inbox both, has a credential the issuer mints`, below the 369 measured so that a later
  permission has room; and `a poster that lists its own inbox is still read as one that may post`, over `mayPostUnder`.
- [x] **Failing case,** in `test/nats-server-permissions.integration.mjs`: `A58 the server lets a member list an inbox it
  is granted, and refuses one it is not`.
- [x] **Run** both files; fail, implement, green; then `test/board-port-nats.integration.mjs` and
  `test/recorder.integration.mjs`. **Build. Commit.**

### T9: `board inbox` (P-INBOX, A56, A57, A59)

**Files:** create `src/inbox.mjs`, `src/local/inbox.mjs`, `src/nats/inbox.mjs`; modify `src/adapter.mjs`, both adapters,
`TECH_DEBT.md`, `KNOWN_LIMITATIONS.md`, `TESTING.md` (its real-system cases),
`src/listing.mjs`, `src/local/history.mjs` (a recorder's sources), `src/subcommands.mjs` (`inbox`, whose `not-granted` says
that on NATS a grant made since the credential was issued takes a new one, and that a running session uses it by giving
the command the new keeper's socket in `BOARD_KEEPER`, or by starting again, and in `show` and `facts` whom they answer), `README.md`; tests
`test/inbox.test.mjs`, `test/listing.test.mjs`, the port suite, `test/board-command.integration.mjs`,
`test/nats-member-operations.integration.mjs`.

**Consumes:** T1, T2's `isUnread`, T5's `headersOnly`, T8's `inboxFilters`. **Produces:**

- The port operation `inbox(reader, whose, { unread: boolean }) -> Promise<InboxItem[]>`, oldest first in the board's
  order, `InboxItem` being a post with `facts`, or `{ id, unreadable }`.
- `inboxItem({ id, post: () => Post, facts: () => object }) -> InboxItem` in `src/inbox.mjs`: the stand-in where either
  cannot be read.
- `refuseUnlessMayListInbox(reader, whose, mayRead)` in `src/listing.mjs`: `<reader> may not read the inbox of <whose>`.
- The subcommand `inbox`, form `--as <id> [--of <id>] [--unread]`, printing `{ "inbox": [...] }`, refusing as `posts`.

Locally `--unread` reads the ids the member's head lists and each message by its id, and the whole inbox reads the
recipient's pages, all through one mark; the caller is checked as `posts` checks it. On NATS `--unread` lists the unread
entries and the whole inbox lists the posts, each by address and size alone (T5's
`headersOnly`). Both then get each message's post and facts at its
address, a group's together, and `--unread` keeps those `isUnread` holds for, since a receiver removes an entry after its
read is held. `inboxGroups(listed: { address, bytes }[]) -> { address, bytes }[][]` in `src/inbox.mjs` makes the groups:
in order, at most 8 MiB and 500 messages each, a larger message alone. A recorder's local sources gain the posts to, and facts about, each
member whose inbox it may read.

- [x] **Failing cases,** in `test/inbox.test.mjs`: `A57 an item is its post with its facts`; `A57 a message whose post or
  a fact of whose cannot be read is its id and why`; `A65 messages are read in groups of bounded size and number, in
  order, and one over the bound alone`. In `test/listing.test.mjs`, the refusal's wording.
- [x] **Failing cases,** in a suite of their own, `test/support/places/inbox-suite.mjs`, run on both boards as the port
  suite is, which has no room left: `A56 a member lists its own inbox, and another's under a grant alone`, the
  refusal `not-granted`; `A57 unread leaves out a read and a returned message and keeps an undeliverable one, oldest
  first, and the whole inbox gives all with their facts`; `an inbox read changes nothing`: `unreadCount` and `take` answer
  as before it; `A59 a member that posts to nobody is given, in its records, the messages to a member whose inbox it may
  read`.
- [x] **Failing case,** in `test/board-command.integration.mjs`: `inbox prints the messages to its member, and --of and
  --unread are taken`.
- [x] **Failing real-system case,** in `test/nats-member-operations.integration.mjs`: `A65 an inbox of more than the server
  keeps waiting for a connection is listed whole, with --unread and without`: eighty posts of 1 MiB, recorded as the
  forwarder records them.
- [x] **KNOWN_LIMITATIONS:** a member that takes its messages with `listen` and marks none read has what it handled
  returned to its senders when it is retired, and shown unread in its inbox; marking each read avoids it.
  It links an entry of `TECH_DEBT.md`, as each there does: only the listener's own place tells what was listened to, and
  the entry is revisited where `listen` records a read of its own.
- [x] **TECH_DEBT:** `board posts` and a recorder's `records` list whole messages, so over 64 MiB of them
  on one listing has the server close the connection. They would read in groups as an inbox does.
- [x] **Failing case,** in `test/nats-member-operations.integration.mjs`: `an inbox granted after the credential was
  issued is refused not-granted until a new one is`.
- [x] **Run** those files on both boards; fail, implement, green; `node --run check:docs`. **Build. Commit.**

### T10: The flow and the documents (A61)

**Files:** create `test/flows/retired-member.flow.mjs`; modify `test/support/places/real-harness/harness-flow.mjs`, `README.md`, `TESTING.md` (the flow's row),
`TECH_DEBT.md`.

- [x] **Failing flow,** on both boards, through the shipped commands: `A61 a coordinator sees what its agent has not read,
  retires it, and the sender learns whom to write to instead`. The sender is a third member. The lead's `inbox --of <builder> --unread` gives the
  message; the table gains `retiredTo`; the sender's `facts` is awaited until `returned.successor` is the lead; its next
  post is refused `retired` with the lead in `why`; `state`, `present` and
  `heartbeat` each give `retiredTo`; the inbox is `[]` with `--unread`, and holds
  the message without it.
- [x] **Failing case,** in the flow every harness shares, left out unless the harness offers `resume`: `A54 a message
  returned while its member's session was ended is not handed to the session taken up, which reads the next post`. The
  session ends; a message is posted; the member is retired and `returned` awaited; the retirement is undone and a whole pass waited for;
  a second message is posted; the session is taken up and is handed the second alone.
- [ ] **README:** in the part on grants, what `retiredTo` and `inbox` do, that a successor's entry stays while a member
  is retired to it and what happens where it does not, when a retired member may leave other members' `read` and
  `inbox` lists, that its own entry and its place in `address` lists stay while anyone may write to it, and what is lost
  without them, that on NATS agents are best defined and granted ahead of the credential that is to cover them, that a
  credential for a grant only added needs no revocation, and that `board revoke` refuses every credential issued before
  it, so it comes before the new one is issued, that a returned message cannot be un-returned, that a post
  refused meanwhile is posted again under a new id,
  and that on a local board a retirement takes effect once a forwarder runs, which any board
  command of the user who owns the board folder starts. Where a system starts the forwarder on a request, both recipes
  watch the board's `grants` folder beside the outboxes, so a change to a table starts it, and a table is changed by
  renaming the new one over it, since a folder's watcher need not see a file rewritten in place. See each recipe start an
  idle board's forwarder on such a change, on its own platform, and say in the journal which was not run. The example
  table is `json`. The upgrade paragraph already tells a user of a changed form what to do; confirm it holds.
- [x] **TECH_DEBT:** in the entry T7 rewrote on the length of a NATS credential, what an inbox grant adds
  and the design's table of agents, with what it depends on.
- [x] **Run** `BOARD_COMMANDS_FROM=dist node --test test/flows/retired-member.flow.mjs`, the same for each installed harness's
  flow file, and `node --run check:docs`.
  **Commit.**

The README steps left open wait for the README's own rewrite. `ROADMAP.md` carries what they owe, under "The README says how
a member is retired and an inbox is read".

### T11: The record, last

- [x] **Merge `main`.** Where it changed `BOARD_FORM` or `VIEW_FORM`, give each a value neither side has used. Remove "Retiring a member, and reading another member's inbox" from `ROADMAP.md`, whole. The
  shared-board entry beside it mentions it as shipped or not at all.
- [x] **Close the journal:** what shipped, what went wrong getting there, and what was recorded for later and where.
- [x] **Review `CHART.md`:** correct what no longer holds and set `reviewed_for` to `retire-and-inbox`.
- [x] **Move the design and this plan** to `specs/done/`, correct the links in and to them, and add the `EFFORTS.md` entry
  `### retire-and-inbox — <date>` under its month: prose on what was delivered and learned, then a line linking design,
  plan and journal.
- [x] **What `README.md` still owes,** where the captain's answer has not come: an entry of `ROADMAP.md` with what a reader
  must be told, taken from the held steps above, so it outlives this plan.
- [x] **Commit,** then run the full gate at that commit.
