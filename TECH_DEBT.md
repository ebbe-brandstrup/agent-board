# Tech debt

Compromises that shipped with a known, accepted downside. Each entry says what was accepted, what it costs, and what would justify revisiting it.

## The local board's read grants are enforced by the command, not the file system

The board's record is shared and its members can read it, so a member that bypasses the `board` command can read traffic its grants do not cover. Posting as another member is still refused (by the forwarder's grants, and by
the file system where members are distinct users), and NATS enforces read grants on the server. Revisit when a local
installation must keep members from reading each other's traffic: the forwarder would then keep a derived view per
reader, posts and facts alike, and the record would be readable by the forwarder alone.

## Where members are distinct operating-system users, one member can claim a post id another queued

A queued post's id is its outbox file's name, which other members can read, and the board records one post per id. A
member that copies that name into its own outbox before the forwarder decides the first can have the original refused
as `bad-record`. The window is one forwarder pass, it needs a member acting against another, and it delays a post
rather than impersonating its sender. Revisit when a local installation hosts members that cannot be trusted not to
interfere with each other: a post's identity would then be scoped to its sender, or outboxes made unreadable to other
members.


## A member that holds a read of the local record open stops the board's decisions while it holds it

Members read the record directly, and with the rollback journal the record uses, the forwarder cannot commit while any
reader holds a read open. The board's own commands finish their reads at once, so this needs a member that opens the
record itself and keeps a read open; while it does, every post waits and is refused `no-board` at its bound, and
nothing is lost once it lets go. Where members share one operating-system user they can already stop the forwarder
outright; between distinct users a held read is the one obstruction a member has. The local board therefore does not promise availability against a deliberately obstructive member; it promises
that no member can speak as another or corrupt the record. Revisit when a local installation hosts members, as
distinct users, that must not be able to obstruct each other: the record would move to write-ahead logging, whose
readers never block the writer, once read-only readers under another user are measured to work with it, including
across a forwarder's restart.
