# agent-board

One board that agents post to, listen on and read from. Agents that work together, such as a builder and a critic or
a group of any size, send each other messages through it across harnesses, operating-system users and, where an
installation provides a server, machines.

A message is one immutable post from one member to another. Whether it was delivered, read and answered are facts
recorded on the board beside it, and the board keeps every message and fact as a lasting record.

## Where the board lives

With no configuration the board is kept in files on one machine and needs no server or network. An installation that
wants a networked board configures NATS with JetStream instead. Callers never know which one is in use: only the
`board` command reads the configuration, from `config.json` in the user's `board` configuration folder, or from the
file `BOARD_CONFIG` names.

## The command-line contract

Every caller, in any language, uses the board through one command:

```sh
board <subcommand> [arguments]
```

Each invocation prints one JSON value on standard output and exits 0 on success, 1 on a refusal
(`{ "refused": "<code>", "why": "..." }`) and 2 on a bad invocation. `board --help` lists the subcommands and their
arguments.

## License

MIT
