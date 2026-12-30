# Future ideas

Ideas no [`ROADMAP.md`](ROADMAP.md) entry owns. Nothing here is scheduled; an item leaves this file by being drawn into the roadmap.

## A reply that is owed, not only one that was given

The board records a reply that was given, as the `answered` fact, but not one that is owed, so a request nobody
answers ends in silence for the member who asked. A post could ask for an answer within a time limit and then end in
exactly one of two facts: `answered`, or `unanswered` once the limit passes. The forwarder pass that writes
could-not-deliver would write `unanswered` too, so the reply side gets the same never-silent guarantee as delivery,
on the same parts. Prior art: infinitary (github.com/infinitary-labs/infinitary-apps, MIT) records a requested answer
that never comes as response-missing, in its `docs/inbox.md`.

## Leaving a thread and searching messages by text

Deferred from the owner-reads effort: letting a participant leave a thread so it no longer appears in their open
listings, and searching messages on the board by their text without running a separate recorder SQLite view.
