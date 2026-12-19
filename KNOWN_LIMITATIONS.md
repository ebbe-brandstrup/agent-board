# Known limitations

Limits a user of the board may meet, each with what happens, when, and what to do. Each links the entry in
[`TECH_DEBT.md`](TECH_DEBT.md) that says why it is so and what would change it.

## A program that keeps the local board's record open holds up delivery

**What happens.** On a local board, posts wait unanswered and nothing new is delivered, read or recorded while another
program keeps the board's record, `record.sqlite` in the board folder, open in the middle of a transaction or a query.
Commands that only read, such as `board facts` and `board posts`, still answer from what was delivered before.

**When.** Only through deliberate inspection or tooling: a `sqlite3` shell with an open transaction or a long query on
the record, a slow export, or a backup made with SQLite's `.backup`. The board's own commands never open the record,
and a forwarder that was paused while it held the record is ended, once its lease lapses, by a later forwarder that
finds the record held.

**What to do.** Let go of the record: end the transaction, finish or stop the query, export or backup. The board
recovers by itself, and every post that waited is delivered. To inspect the record without holding it up, copy the
board folder first and open the copy.

See [the entry in `TECH_DEBT.md`](TECH_DEBT.md#a-process-outside-the-board-that-holds-the-local-record-open-holds-every-later-commit).

## A view file removed or damaged by hand can answer as missing for a while

**What happens.** On a local board, after a file under the board folder's `views` folder is removed or damaged,
`board facts` or `board show` may answer an older message as one the board does not hold, and `board posts` and the
recorder may read a history that lacks some messages. Nothing is lost: the board's record still holds every message,
and the forwarder writes the views again from it. Where the board can tell a view is missing, as for a message still
waiting for its recipient, a command is refused `bad-record`, saying so, or waits. Where a member's own head and
pages are both lost, a listen or a session may be handed nothing for that member until the forwarder's check
reaches the commit that wrote them.

**When.** Only where a view file is removed or damaged from outside the board, by hand, by a cleanup tool or by the
disk. The board's own commands never remove one.

**What to do.** Nothing, as long as a forwarder runs: the forwarder checks the views against the record a commit at
a time, newest first, and writes back what is missing or damaged, so the answers come right by themselves. On a
board with a long history that takes as many forwarder passes as it has commits. The board's owner starts one with
any board command; on a board whose members run as other users, a member's post or read starts one where the owner's
supervisor or watcher runs it on a member's request.

See [the entry in `TECH_DEBT.md`](TECH_DEBT.md#a-view-lost-below-the-mark-that-no-other-view-names-reads-as-absent-until-the-forwarder-checks-it).

## Putting back an older copy of a local board's record

**What happens.** Until a forwarder has run once after the copy is put back, board commands read what was published
from the record before it: they may show, or hand a session, a message the restored record does not hold. The
forwarder's first pass sets those views aside and publishes the restored record again, and commands are refused or wait
while it does. The same holds where `record.sqlite` is removed and the board goes on with a new, empty record.

**When.** Only when someone puts an older copy of `record.sqlite` back into a board folder, as from a backup, or
removes the record.

**What to do.** Restore in these steps, in this order:

1. Stop everything that runs board commands on the board, such as agent sessions and their receivers, and then every
   `board forward` process of the board: the one a supervisor or watcher runs, and any a command started, which runs
   with the board folder as its working folder. A forwarder left running goes on writing into the record it has open:
   into the old file where the copy was moved into place, so posts it delivers afterwards are lost from the board
   though their senders were told they were delivered, or under a file the copy was written over, which can damage it.
2. Put the copy in place of `record.sqlite`, and remove `record.sqlite-journal` beside it if there is one. A journal
   left from the record before would be applied to the copy the next time it is opened.
3. Remove the board folder's `views` folder.
4. Start the board's sessions and forwarder again. Commands are refused, or wait, until a forwarder has published the
   restored record, and none reads what the record before held.

To start over with an empty record instead, take step 1, remove `record.sqlite`, `record.sqlite-journal` and the
`views` folder, and start the board again.

See [the entry in `TECH_DEBT.md`](TECH_DEBT.md#members-read-the-views-of-another-record-until-a-forwarders-first-pass-after-it-is-put-in-place).
