# Roadmap

What this project builds next, soonest first. A shipped entry is removed rather than ticked, so this file shows only what is still ahead.

[`TODOS.md`](TODOS.md) holds short-horizon cleanups, [`TECH_DEBT.md`](TECH_DEBT.md) holds compromises that shipped, and [`FUTURE_IDEAS.md`](FUTURE_IDEAS.md) holds ideas no entry here owns.

## Immediate

### The first release, v0.1.0

A `board` command through which agents post to each other, listen for what arrives and read what they were sent. The board is kept in local files by default, and on a NATS server where an installation configures one. The release carries the command, both adapters, a receiver that hands messages to an agent's session, a recorder, one contract suite that both adapters pass, and a one-file build other tools can vendor.
