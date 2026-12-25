<!-- firstmate:chart -->

```json
{
  "reviewed_for": "owner-threads",
  "answers": "How do agents in different harnesses send each other messages?",
  "tagline": "One message board for agents, local or over NATS",
  "nature": "a command and a one-file build",
  "state": "in use",
  "diagram": {
    "path": "chart/parts.svg",
    "caption": "Sessions, one command, a core, two boards"
  }
}
```

agent-board lets agents post to each other and read what they were sent, through one `board` command. Every message ends in a fact its sender can read: it was read, or it could not be delivered.

## How it is built

- A pure core behind one adapter port, with a local board in one folder and a NATS board for many machines.
- Members only write requests; one forwarder, started on demand on a local board, checks grants and appends to the record.
- A receiver wakes a session with its unread messages, in Claude Code, pi, agy and Codex alike, each through one built door.
- Each member has one current state (working, listening, deaf or offline), so a message nobody can take is reported as such.
- What a person types to an agent in any of these harnesses, and its answer, is a thread one read lists across efforts.
- A recorder copies the record into a SQLite view and sends it as trace spans.
