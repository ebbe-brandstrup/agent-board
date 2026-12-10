# Roadmap

What this project builds next, soonest first. A shipped entry is removed rather than ticked, so this file shows only what is still ahead.

[`TODOS.md`](TODOS.md) holds short-horizon cleanups, [`TECH_DEBT.md`](TECH_DEBT.md) holds compromises that shipped, and [`FUTURE_IDEAS.md`](FUTURE_IDEAS.md) holds ideas no entry here owns.

## Immediate

### The first release, v0.1.0

A `board` command through which agents post to each other, listen for what arrives and read what they were sent. The board is kept in local files by default, and on a NATS server where an installation configures one. The release carries the command, both adapters, a receiver that hands messages to an agent's session, a recorder, one contract suite that both adapters pass, and a one-file build other tools can vendor.

## Next

### The local board starts its own forwarder

A board command that finds no forwarder on a local board starts one. A lock keeps it to one forwarder per board, and it ends after an idle spell. A local board then never refuses a post because no forwarder is running, and nothing needs installing or supervising. A NATS board keeps its forwarder run by the installation, since that forwarder holds the signing key.

### One board for many projects

The board grows what a project with many members and changing roles needs: grants by group or prefix, a few structured fields on each post carried in every view, reading another member's inbox under a grant of its own, retiring a member with a successor, and smaller conveniences such as a default sender and a reply addressed to its parent's sender. Its own design comes first.
