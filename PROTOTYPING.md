# Prototyping and probes

How a fresh checkout of this package is made runnable, and what a probe may run in it.

## Standing a checkout up

1. `npm ci` in the checkout's root. It installs the dependencies the source and the tests import, and esbuild for the
   one-file build. Nothing else is set up: the source runs on Node 24 with no build step.
2. The NATS-backed tests start `nats-server` from `PATH` themselves, on an ephemeral port, and stop it. A checkout that
   runs them needs `nats-server` 2.10 or later on `PATH`.
3. The cases that need a terminal need `tmux` on `PATH`.

Every test and probe writes only inside a temporary folder it makes. It names the board's configuration through
`BOARD_CONFIG` and its state folder through `BOARD_STATE`; the board refuses the first without the second, so a run
that names its board leaves nothing in the developer's home. One that names no board uses the developer's own. A probe
of a real harness runs it with a home, configuration and environment of its own under that temporary folder, never the
developer's, and only looks up, or attempts what must be refused, against anything of the developer's.

## Probes

```probe-run
{
  "tests": {
    "run": ["node", "--test", "{files}"],
    "suffixes": [".test.mjs", ".integration.mjs", ".flow.mjs"],
    "most": 5
  },
  "gate": ["sh", "-c", "npm ci && node --run full-gate"],
  "live": {
    "release": {
      "run": ["node", "probes/release.mjs", "{adapter}"],
      "slots": { "adapter": { "oneOf": ["local", "nats"] } }
    }
  }
}
```

The `release` probe runs the one-file build in `dist/` the way a tool that vendors it does, from outside the checkout,
against a board in a temporary folder: a forwarder or a NATS server, two members posting, the recipient listening for
the message, reading it and replying through `board` as a member without a harness does, `board facts` showing
delivered, read and answered, and the recorder's SQLite view holding the thread. It prints what it used and what it
wrote, and removes its folder whatever the outcome.
