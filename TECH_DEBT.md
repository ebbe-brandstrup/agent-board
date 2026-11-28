# Tech debt

Compromises that shipped with a known, accepted downside. Each entry says what was accepted, what it costs, and what would justify revisiting it.

## The local board's read grants are enforced by the command, not the file system

The log is the board's shared record and its members can read it, as they can each other's inbox copies, so a member that bypasses the `board` command can
read traffic its grants do not cover. Posting as another member is still refused (by the forwarder's grants, and by
the file system where members are distinct users), and NATS enforces read grants on the server. Revisit when a local
installation must keep members from reading each other's traffic: the forwarder would then keep a derived view per
reader, posts and facts alike, and the log would be readable by the forwarder alone.
