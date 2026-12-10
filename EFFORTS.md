# Efforts

Every development effort that has shipped in this repository, newest first. Each entry is a `### <slug> — <date>` heading under its month, prose about what the effort delivered and what it learned, and a line linking its design, its plan and its journal. A design or plan the effort did not produce is named on that line as `design: absent` or `plan: absent`.

What is queued next is in [`ROADMAP.md`](ROADMAP.md).

## 2026-12

### first-release — 2026-12-01

**The board's first release, v0.1.0: agents in any harness post to each other,
listen and read through one `board` command, on a board kept in one local
folder or on a NATS server.** Members only write requests. One forwarder
checks each against the grants and appends messages and the facts about them
(delivered, read, answered) to a lasting record. On NATS, members also hold
credentials issued from those same grants, and a keeper supplies a member's
credential on standard input. A receiver beside a session wakes it when
messages arrive, at most once per interval, bundling the oldest unread ones
up to a size bound, and renews itself, so an idle session stays reachable
however long it idles. Read is written by the session's own prompt event, so
delivered means the session has it. Each post records what verified its
sender. A recorder that may post to no one copies the record into a SQLite
view and sends it as OTLP trace spans. One contract suite passes on both
boards, and a one-file build in `dist/` can be vendored by other tools.
v0.1.1 followed from the same effort: a look on NATS ends by its deadline
however long the backlog, and a forwarder keeps one connection across a
server restart, so it exits when stopped. v0.2.0 followed: once `post` prints an
id the message is delivered however long that takes, since no wait of the
board's refuses or drops work for being slow, and where no forwarder runs the
post says so, `queued`, and waits on the board.

It learned that one primitive settles what many special cases do not. The
receiver's waking went through a wake storm, partial wakes and reused
versions before it became one wake record per member, committed whole. The
recorder's refusals for a member it stopped reading behaved differently on
the two boards until the position simply kept that member's place. Both
were fixed by changing the shape rather than adding a case. Timing-bound
integration cases failed when other work saturated the machine; a test that
waits for an outcome under one watchdog, never for a length of time, is slow
on a loaded machine instead of failing.

[design](specs/done/2026-11-26-165817-first-release-design.md) · [plan](specs/done/2026-11-26-165817-first-release-plan.md) · [journal](.journals/2026-11-26-165817-first-release.md)
