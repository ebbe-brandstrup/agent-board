# Retiring a member, and reading another member's inbox: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a member is retired by naming its successor in its grants entry, which refuses posts to it and returns what it
had not read, and a member lists its own inbox, or another's under a grant.

**Architecture:** the grants core reads two new words of an entry. The forwarder's pass gains one step that writes a
`returned` fact for each unread message of a retired member, through a store each board provides, as the undeliverable
step does. An inbox is one new port operation over what both boards already publish.

**Tech stack:** Node 24 ESM, `node --test`, SQLite and NATS JetStream as they are used now. No new dependency.

**Spec:** [`2026-12-25-120857-retire-and-inbox-design.md`](2026-12-25-120857-retire-and-inbox-design.md). Its parts
(P-…) and criteria (A50 to A61) are named here and not restated.

**Journal:** [`journal.md`](../efforts/2026-12-25-retire-and-inbox/journal.md).

## Implementation handoff

- **Branch:** `implement/retire-and-inbox`, merging into `main`.
- **Order:** T1, T2, T3, T4, T5, T6, T7, T8, T9, T10. T6 needs T1 and, for its NATS part, T5; T7 needs only T1.
- **Gates:** `node --run quick-gate` on each task, and the integration files the task names. The full gate runs once, at
  the final commit.
- **Shared files.** The owner-threads effort changes `src/grants.mjs`, `src/records.mjs`, `src/forwarder/decisions.mjs`,
  `src/nats/permissions.mjs`, `src/subcommands.mjs`, `src/board-form.mjs` and the recorder's view too. Merge `main` before
  a task that touches one; what conflicts is merge work. Two efforts that raise a form to the same number do not
  conflict, and a board of one would then be read by the other, so T2 names the board's form in words, and each merge of
  `main` checks both forms against what `main` holds.
- **What owner-threads changes under T7, once `main` holds it.** A NATS address names its recipient in one token, so one
  sender's posts are one filter whoever they are to. The design's table then has one size where it has two, and A58's
  case one kind of recipient: measure both again. `mayPostUnder` reads back from a credential whether its member may
  post. It must not take a member's listing of its own inbox for a sign that it may not: T7 adds a case that a poster
  which lists its own inbox is still read as one that may post.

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
   words, never an empty list. T8.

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

- [ ] **Failing cases,** in `test/retirement.test.mjs`, over `a`, `b`, `c` defined:
  - `A50 a member is retired to the successor its entry names, and a chain to the last one`: `a→b, b→c` gives
    `{ a: 'c', b: 'c' }` and no fault.
  - `A50 a successor no table defines retires nobody whose chain meets it`: `a→b, b→x` gives no successors, and faults
    naming `a` and `b`, one each.
  - `A50 a chain that comes back to itself retires nobody on it or leading to it`: `a→b, b→a, c→a`, and `a→a`.
  - `A50 tables that name different successors for one member retire it by neither, and one fault names both`; the same
    successor in two tables is no fault.
  - `A50 a member no table defines is not retired, whatever a table says of its successor`.
  - `A51 the advice names the successor's place, and sends only other members to write to it`.
- [ ] **Failing cases,** in `test/grants.test.mjs`: `A50 a faulty retirement leaves the member's address, read and inbox
  as they were`; `a member several tables define has the union of its inbox lists`; `an inbox grant naming a member no
  table defines is a fault`; `A56 a member reads its own inbox without a grant, another's only under one, and an
  undefined member reads none`; `a retiredTo that is not a member id refuses its table`; `A50 a member
  whose tables give it different users is not retired`; `A50 a table refused whole states no retirement, and another's stands`.
- [ ] **Failing case,** in `test/message-shown.test.mjs`: `A56 an inbox grant shows a message to its recipient's reader,
  and does not let that reader mark it read`: `isShownTo` is true and `refuseMarkUnlessRecipient` throws `not-granted`.
- [ ] **Run** `node --test test/retirement.test.mjs test/grants.test.mjs test/message-shown.test.mjs`; see them fail;
  implement; run green, then the quick gate. **Commit.**

### T2: A returned fact, and the order of outcomes (P-RETURNED, P-FORM, A52, A59, A60)

**Files:** create `src/outcomes.mjs`; modify `src/records.mjs`, `src/board-form.mjs`, `src/nats/undeliverable.mjs`, `src/local/undeliverable.mjs`,
`src/unreadable.mjs`, `src/recorder/view.mjs`, `src/recorder/rows.mjs`, `src/recorder/spans.mjs`,
`src/subcommands.mjs` (what `facts` prints), `README.md` (its row, the paragraph on a message's outcome, and the
recorder's list of kinds and of what a span carries); tests `test/records.test.mjs`,
`test/recorder-rows.test.mjs`, `test/recorder-spans.test.mjs`, `test/recorder-view.integration.mjs`,
`test/flows/could-not-deliver.flow.mjs`, and the tests that hold the stored forms.

**Produces:**

- `FACTS.returned`: `{ fields: { successor: 'text' }, means }`. `newFact({ fact: 'returned', about, by, at, successor })`
  takes and gives `successor` as a `MemberId`, and refuses text that is none, `bad-member`.
- `meaningOfReturned(member, successor) -> string`, which says: the member was retired before it read this message; T1's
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
- `CARRIED_FIELDS` gains `successor`, so the recorder's row, column and span attribute `board.fact.successor` follow.
  `VIEW_FORM` is `3`, or the first number above what `main` holds, and `BOARD_FORM` is `'5-returned'`.

- [ ] **Failing cases,** in `test/records.test.mjs`: `A52 a message's outcome is read, then returned, then
  undeliverable`, over every subset of the three; `A52 no outcome is recorded over itself or one that outranks it`:
  `mayRecordOutcome('returned', { undeliverable })` is true, and false beside `read` or `returned`; `a message is unread
  until it is read or returned, and an undeliverable one is unread`; `a returned fact round-trips with its successor, and
  is refused without one`; `a returned fact's answer names the successor and what it means`; `A52 only a message's outcome
  says what to do`: undeliverable beside returned, returned beside read, and undeliverable beside read each keep their
  fields and lose their `means`.
- [ ] **Failing cases,** in the recorder's files: `A59 a returned fact's row, view and span carry its successor`; `A60 a
  view of form 2 is refused bad-view and left as it is`. In `test/local-folder-form.test.mjs`, the case that
  refuses another form takes `'4'`, and what `main` holds by then, among its forms, and A60 in its title; the NATS board's
  refusal of another form stands in `test/nats-provision.integration.mjs`.
- [ ] **Update** A24 in `test/flows/could-not-deliver.flow.mjs`: after the read, the undeliverable fact is the earlier one
  without its `means`.
- [ ] **Update by hand** the held forms the failures name: `test/nats-record-form.test.mjs` (with a returned record),
  `test/stored-records-form.test.mjs` and `test/local-board-form.integration.mjs`.
- [ ] **Run** `node --test test/records.test.mjs test/recorder-rows.test.mjs test/recorder-spans.test.mjs
  test/nats-record-form.test.mjs test/stored-records-form.test.mjs test/recorder-view.integration.mjs
  test/local-board-form.integration.mjs test/local-folder-form.test.mjs`; fail, implement, green; `node --run
  check:docs`. **Build,** then `BOARD_COMMANDS_FROM=dist node --test test/flows/could-not-deliver.flow.mjs`. **Commit.**

### T3: A post to a retired member is refused (P-REFUSED, A51)

**Files:** modify `src/forwarder/decisions.mjs`, `src/addressing.mjs`, `src/subcommands.mjs` (the `retired` refusal of
`post`), `README.md` (its row for `board post`); tests `test/forwarder.test.mjs`, `test/addressing.test.mjs`.

**Consumes:** T1's `successorOf`. **Produces:** `refuseWhereRetired(to: MemberId, successor: MemberId | undefined)` in
`src/addressing.mjs`, throwing `retired` with the reason `<to> is retired and takes no posts; ` and then
T1's `whereToWriteInstead`. `checkPost` asks it only where the board holds nothing under the id.

- [ ] **Failing cases,** in `test/forwarder.test.mjs`: `A51 a post to a retired member is refused retired, naming its
  successor`; `A51 a sender that may not address a retired member is refused not-granted, and told nothing of the
  retirement`: the reason holds neither `retired` nor the successor; `A51 a recorded post asked for again after its
  recipient was retired is settled`; `A51 a recorded post whose text cannot be read is told so when
  asked for again, its recipient retired or not`; `a reply to a retired member is refused, and records nothing about its parent`; `a
  retired member's own post and read are decided as any member's`.
- [ ] **Run** `node --test test/forwarder.test.mjs test/addressing.test.mjs`; fail, implement, green; `node --run
  check:docs`. **Build. Commit.**

### T4: The forwarder returns a retired member's messages, on the local board (P-RETURNED, A53, A54)

**Files:** create `src/forwarder/returning.mjs`, `src/local/returning.mjs`, `test/support/places/returned-suite.mjs`;
modify `src/local/forwarding.mjs`, `src/local/undeliverable.mjs`, `src/local/record-schema.mjs`,
`src/local/record-reads.mjs`, `src/local/wake-records.mjs` (`readAmong`), `src/receiver/receiver-walk.mjs`
(`isReadAsFarAsKnown`), `src/subcommands.mjs` and `README.md` (`listen` gives a message whatever became of it, returned
included), `TESTING.md` (its
fixture table); tests `test/returning.test.mjs`, `test/receiver-wakes.test.mjs`,
`test/support/places/local/decided-records.mjs`, `test/board-port-local.integration.mjs`.

**Consumes:** T1's `retiredMembers`; T2's records. **Produces:**

- In `src/forwarder/returning.mjs`: `returnedFacts({ unread: { id: BoardId, to: MemberId }[], successor: MemberId, now:
  string }) -> Fact[]`, and `returnedToSenders(store, { grants, now: string, progressed }) -> Promise<number>`, how many
  it wrote, which asks the store about retired members alone and calls `progressed` after each. `now` is the pass's
  time.
- `ReturnStore`: `unreadOf(member, progressed) -> Promise<{ id, to, ... }[]>`, which calls `progressed` after each ask of
  the board that the messages' number makes grow, and `append(decided: { fact, message }[], progressed)
  -> Promise<number>`, which writes a fact only where no read of its message is held, and leaves no message it was given on the member's unread list.
- `appendOutcomes(record, facts, sayFault)` in `src/local/undeliverable.mjs`, in place of `appendUndeliverable`, for
  either of the forwarder's kinds. The store's `append` gives it at most 500 facts at a
  time, each a commit, and calls `progressed` between them, so a long mailbox does not hold the forwarder past its lease.
- `readAmong` drops a hand-over, and `isReadAsFarAsKnown` leaves a message out of a wake, where `isUnread` is false of its
  facts. Both are renamed for that.

The record keeps a returned message off the member's unread list by the trigger that does so for a read: a `returned` fact
sets `read_in` where it is null, and leaves `acknowledged_in` alone. Rename `read_in` for what it then holds, the commit at which
the message left the unread. The step runs in `forwardOnce` after the first publication and before the undeliverable
step, and the pass publishes again where either wrote.

- [ ] **Failing cases,** in `test/returning.test.mjs`: `A53 each unread message of a retired member is returned, by the
  member, to its successor`, over `returnedFacts`; `no message gives no fact`.
- [ ] **Failing case,** in `test/receiver-wakes.test.mjs`: `A54 a message returned after it was gathered is left out of
  the wake`.
- [ ] **Failing cases,** in the returned suite, run on the local board here and on NATS by T5:
  - `A53 a pass returns what a retired member had not read, an undeliverable message among them, and leaves a read one`:
    three messages, and one to a member that is not
    retired, the table changed, and `facts` awaited; the last is still unread and holds `delivered` alone; then `returned.successor` is the successor on two, and the
    third holds `delivered` and `read` alone.
  - `A52 a return decided before its message was read and appended after the read is not written`.
  - `A52 a read recorded after a return stands beside it`.
  - `A54 a returned message is not waiting or handed over, while a later one is once the member is no longer retired`: three
    returned, the retirement undone, a whole pass waited for (`afterAPass`), then one posted; `unreadCount` is 1 and
    `nextUnread` gives the later one.
  - `a message is listened to once, whether it was returned or not`: `take` gives a returned message, then the next.
  - `A54 a wake record drops a returned message`: handed to a run, then returned, then gone after the next change.
  - `A54 a returned message is shown whole to its sender's reader and to its recipient`.
- [ ] **Run** `node --test test/returning.test.mjs test/receiver-wakes.test.mjs test/board-port-local.integration.mjs`; fail, implement, green; then
  `node --test "test/local-*.integration.mjs"`. **Build. Commit.**

### T5: The same on NATS (P-RETURNED, A53, A54)

**Files:** create `src/nats/returning.mjs`; modify `src/nats/undeliverable.mjs`, `src/nats/forwarding.mjs`,
`src/nats/permissions.mjs` (the forwarder may remove unread entries),
`src/nats/unread-walk.mjs`, `src/nats/unread.mjs`,
`src/nats/layout.mjs`'s contract; tests `test/nats-returning.test.mjs`,
`test/nats-unread.test.mjs`, `test/nats-undeliverable.test.mjs`, `test/nats-permissions.test.mjs`,
`test/support/places/nats/decided-records.mjs`, `test/board-port-nats.integration.mjs`.

**Consumes:** T4's `returnedToSenders`, `ReturnStore` and suite. **Produces:** `natsReturnStore(client, sayFault)`;
`appendOutcome(client, { fact, address }) -> Promise<boolean>` in `src/nats/undeliverable.mjs`, used by both steps.

`append` writes the fact, then removes the message's unread entry whether or not the write was taken, since either way a
read or a return is held. An entry whose key names no message is said and passed. `take` does not change. The unread walk settles, and the count leaves out, an entry whose read or return is held, so an entry
left behind is never handed over, whether or not its member is still retired. In `forwardOnce` each of the two steps meets a fault as the undeliverable step does
now, so a fault in one does not keep the other from running.

- [ ] **Failing cases,** in `test/nats-returning.test.mjs`, over the wire's stand-in: `reading a retired member's unread
  entries reports progress after each, however many there are, and after a retired member with none`; `a fault in returning is said, and the undeliverable step
  still runs`, over the pass's steps after its requests, which `src/nats/forwarding.mjs` exports for it as it does
  `decidedUnder`. In `test/nats-unread.test.mjs`: `A54 a returned message's entry is settled by the walk, and handed to
  nobody`.
- [ ] **Failing cases,** in `test/board-port-nats.integration.mjs`, the return recorded as `recordAsDecided` does, which
  leaves the entry: `A54 a returned message whose entry was left behind is neither counted nor handed over, its member not
  retired`; `A53 the next pass of a retired member's forwarder takes a left entry off the list`.
- [ ] **Failing case,** in `test/nats-permissions.test.mjs`: `the forwarder removes unread entries, and writes no other
  key of a member's`. The existing case that a forwarder holds no `$KV.unread` subject changes with it.
- [ ] **Run** `node --test test/nats-returning.test.mjs test/nats-unread.test.mjs test/nats-permissions.test.mjs test/nats-undeliverable.test.mjs
  test/board-port-nats.integration.mjs`; fail, implement, green. **Build. Commit.**

### T6: `state`, `present` and `heartbeat` say a member is retired (P-SAID, A55)

**Files:** create `src/nats/retirements.mjs`; modify `src/adapter.mjs`, `src/local/adapter.mjs`, `src/nats/adapter.mjs`,
`src/nats/layout.mjs` (bucket `retired`), `src/nats/permissions.mjs`, `src/nats/forwarding.mjs`, `src/records.mjs`,
`src/member-state.mjs`, `src/subcommands.mjs`, `src/receiver/commands.mjs` (the `board-state` door, which answers as
`board state` does, through the same function), `README.md`; tests `test/member-state.test.mjs`,
`test/nats-retirements.test.mjs`, `test/nats-permissions.test.mjs`, `test/support/places/board-port-suite.mjs`.

**Consumes:** T1's `successorOf` and `retiredMembers`. **Produces:**

- The port operation `successorOf(member) -> Promise<MemberId | undefined>`, for any caller.
- `withRetirement(answer, { member, successor })` in `src/member-state.mjs`: the answer as it is without a successor, otherwise with
  `retiredTo` and `means` in place of any it had. `meaningOfRetirement(member, successor)` in `src/records.mjs` says: the member
  is retired, a post to it is refused, what it had not read is returned to its senders, and T1's `whereToWriteInstead`.
- `retirementChanges({ stated: Map<string, string>, published: Map<string, string> }) -> [string, string][]`, the keys to
  write with their values, an undone retirement's being empty, in `src/nats/retirements.mjs`, with what reads the bucket from where the run last read it, as
  `issuedMembers` in `src/nats/forwarding.mjs` does, reporting progress as it reads.

The key is the member's, as in `presence`, and the value the successor's id, or empty. No key is removed, since a removal's
marker lapses and a forwarder reading on from its place would miss it. The pass publishes once its requests are decided and before it returns messages, so a slow or failing write holds up no
request; a fault in it is said, and the pass goes on. A member's credential may get any key of the
bucket and write none; the forwarder may write them all.

- [ ] **Failing cases:** in `test/member-state.test.mjs`, `A55 a retired member's state, presence and heartbeat name its
  successor and say to write to it, whatever its session is doing`, over a working, a deaf and an absent one; in
  `test/nats-retirements.test.mjs`, `what is published is made equal to the tables`: a new, a changed, an undone and an
  unchanged retirement, and one another forwarder undid; `a fault in publishing is said, and the messages are returned`; in `test/nats-permissions.test.mjs`, `a member looks up any retirement and writes none`; in the
  port suite, `A55 a member's successor is given to any member while the table names it, and not once it does not`.
- [ ] **Run** those files and `test/board-port-local.integration.mjs`, `test/board-port-nats.integration.mjs`,
  `test/nats-provision.integration.mjs`; fail, implement, green; `node --run check:docs`. **Build. Commit.**

### T7: A NATS credential carries its inbox grants (P-INBOX, A58)

**Files:** modify `src/nats/permissions.mjs`, `src/nats/connect.mjs`, `src/nats/board-client.mjs`,
`src/nats/stream-views.mjs`, `src/nats/subjects.mjs`; tests `test/nats-permissions.test.mjs`,
`test/nats-server-permissions.integration.mjs`.

**Consumes:** T1's `mayReadInbox`. **Produces:**

- For each other member whose inbox it may read, a credential gets that member's posts and facts by recipient, and lists
  those two filters and its unread entries, under the first of the member's view names alone. A member lists its own
  posts and facts by recipient under that name too; one that posts to nobody keeps listing them under all four.
  The existing case that a reader that may post lists no facts and no posts to it changes: it lists its own, under one
  name, and still no facts of those it reads.
- `viewsAdmitted(permissions, stream, filter) -> string[]`: the view names a credential may list the filter under, which
  `listing` and `following` choose from in place of all four, so no caller names a view.
- `inboxFilters(permissions, whose) -> { posts, facts, unread } | undefined`, undefined where the credential does not
  carry them.
- `postFiltersUnder` gains the same posts, so the forwarder's look-up of a message follows the grant.

- [ ] **Failing cases,** in `test/nats-permissions.test.mjs`: `A58 an inbox grant lets a member get and list one member's
  messages, facts and unread entries, under one view name, and nothing of another's`; `a filter is listed only under the
  names the credential admits`; `A58 a coordinator of a 28-character id with 12 agents of 47-character ids, each addressing
  ids of two lengths, read and inbox both, has a credential the issuer mints`, two below the measured limit so that a
  later permission has room.
- [ ] **Failing case,** in `test/nats-server-permissions.integration.mjs`: `A58 the server lets a member list an inbox it
  is granted, and refuses one it is not`.
- [ ] **Run** both files; fail, implement, green; then `test/board-port-nats.integration.mjs` and
  `test/recorder.integration.mjs`. **Build. Commit.**

### T8: `board inbox` (P-INBOX, A56, A57, A59)

**Files:** create `src/inbox.mjs`, `src/local/inbox.mjs`, `src/nats/inbox.mjs`; modify `src/adapter.mjs`, both adapters,
`src/listing.mjs`, `src/local/history.mjs` (a recorder's sources), `src/subcommands.mjs` (`inbox`, and in `show` and
`facts` whom they answer), `README.md`; tests
`test/inbox.test.mjs`, `test/listing.test.mjs`, the port suite, `test/board-command.integration.mjs`,
`test/nats-member-operations.integration.mjs`.

**Consumes:** T1, T2's `isUnread`, T7's `inboxFilters`. **Produces:**

- The port operation `inbox(reader, whose, { unread: boolean }) -> Promise<InboxItem[]>`, oldest first in the board's
  order, `InboxItem` being a post with `facts`, or `{ id, unreadable }`.
- `inboxItem({ id, post: () => Post, facts: () => object }) -> InboxItem` in `src/inbox.mjs`: the stand-in where either
  cannot be read. `messagesOf(posts, facts)` joins the two lists a NATS board gives into such messages, and passes over a
  fact whose post is not among them.
- `refuseUnlessMayListInbox(reader, whose, mayRead)` in `src/listing.mjs`: `<reader> may not read the inbox of <whose>`.
- The subcommand `inbox`, form `--as <id> [--of <id>] [--unread]`, printing `{ "inbox": [...] }`, refusing as `posts`.

Locally `--unread` reads the ids the member's head lists and each message by its id, and the whole inbox reads the
recipient's pages, all through one mark; the caller is checked as `posts` checks it. On NATS `--unread` lists the unread
entries, gets each message's records, and keeps those `isUnread` holds for, since a receiver removes an entry after its
read is held; the whole inbox lists the two filters. A recorder's local sources gain the posts to, and facts about, each
member whose inbox it may read.

- [ ] **Failing cases,** in `test/inbox.test.mjs`: `A57 an item is its post with its facts`; `A57 a message whose post or
  a fact of whose cannot be read is its id and why`; `facts are given to the message they are about, and one about no
  listed message is left out`. In `test/listing.test.mjs`, the refusal's wording.
- [ ] **Failing cases,** in the port suite: `A56 a member lists its own inbox, and another's under a grant alone`, the
  refusal `not-granted`; `A57 unread leaves out a read and a returned message and keeps an undeliverable one, oldest
  first, and the whole inbox gives all with their facts`; `an inbox read changes nothing`: `unreadCount` and `take` answer
  as before it; `A59 a member that posts to nobody is given, in its records, the messages to a member whose inbox it may
  read`.
- [ ] **Failing case,** in `test/board-command.integration.mjs`: `inbox prints the messages to its member, and --of and
  --unread are taken`.
- [ ] **Failing case,** in `test/nats-member-operations.integration.mjs`: `an inbox granted after the credential was
  issued is refused not-granted until a new one is`.
- [ ] **Run** those files on both boards; fail, implement, green; `node --run check:docs`. **Build. Commit.**

### T9: The flow and the documents (A61)

**Files:** create `test/flows/retired-member.flow.mjs`; modify `test/support/places/real-harness/harness-flow.mjs`, `README.md`, `TESTING.md` (the flow's row),
`TECH_DEBT.md`.

- [ ] **Failing flow,** on both boards, through the shipped commands: `A61 a coordinator sees what its agent has not read,
  retires it, and the sender learns whom to write to instead`. The sender is a third member. The lead's `inbox --of <builder> --unread` gives the
  message; the table gains `retiredTo`; the sender's `facts` is awaited until `returned.successor` is the lead; its next
  post is refused `retired` with the lead in `why`; `state`, `present` and
  `heartbeat` each give `retiredTo`; the inbox is `[]` with `--unread`, and holds
  the message without it.
- [ ] **Failing case,** in the flow every harness shares, left out unless the harness offers `resume`: `A54 a message
  returned while its member's session was ended is not handed to the session taken up, which reads the next post`. The
  session ends; a message is posted; the member is retired and `returned` awaited; the retirement is undone and a whole pass waited for;
  a second message is posted; the session is taken up and is handed the second alone.
- [ ] **README:** in the part on grants, what `retiredTo` and `inbox` do, that a successor's entry stays while a member
  is retired to it and what happens where it does not, that a returned message cannot be un-returned, that a post
  refused meanwhile is posted again under a new id,
  and that on a local board a retirement takes effect once a forwarder runs, which any board
  command of the user who owns the board folder starts. The example
  table is `json`. The upgrade paragraph already tells a user of a changed form what to do; confirm it holds.
- [ ] **TECH_DEBT:** in "On NATS, a recorder's credential reads at most about thirty members", what an inbox grant adds
  and the design's table of agents, with what it depends on.
- [ ] **Run** `BOARD_COMMANDS_FROM=dist node --test test/flows/retired-member.flow.mjs`, the same for each installed harness's
  flow file, and `node --run check:docs`.
  **Commit.**

### T10: The record, last

- [ ] **Merge `main`.** Where it changed `BOARD_FORM` or `VIEW_FORM`, give each a value neither side has used. Remove "Retiring a member, and reading another member's inbox" from `ROADMAP.md`, whole. The
  shared-board entry beside it mentions it as shipped or not at all.
- [ ] **Close the journal:** what shipped, what went wrong getting there, and what was recorded for later and where.
- [ ] **Review `CHART.md`:** correct what no longer holds and set `reviewed_for` to `retire-and-inbox`.
- [ ] **Move the design and this plan** to `specs/done/`, correct the links in and to them, and add the `EFFORTS.md` entry
  `### retire-and-inbox — <date>` under its month: prose on what was delivered and learned, then a line linking design,
  plan and journal.
- [ ] **Commit,** then run the full gate at that commit.
