# Testing

The package is checked by gates, each one npm script run with `node --run <script>` after `npm ci`. Each exits 0 when
everything it runs holds, and non-zero with the failure printed otherwise.

| Gate | Runs | When |
| --- | --- | --- |
| `quick-gate` | eslint, which checks that every name the code and the tests use is defined and that nothing reads or waits on a clock but the one the board is given (`eslint.config.mjs`), then the unit tests, `test/**/*.test.mjs`: pure cores and doors, no board running | on every push, in CI |
| `check:docs` | the checks on the documents: every command form the README gives is one a command's `--help` gives, and the other way round; every command a document shows being run names a subcommand and flags its command gives; every supervisor recipe that keeps a forwarder running starts it again at least one forwarder lease apart and never gives up, and every systemd unit that runs a forwarder sets no start limit; every JSON example parses, and a grants table in one is a table the board takes; every relative link in a Markdown file names a file or folder that exists | on every push, in CI; alone, for a change that touches only documents |
| `check:dist` | that `dist/` holds exactly what the source builds to now; `node --run build` rebuilds it | on every push, in CI, and inside `full-gate` |
| `full-gate` | `quick-gate`, `check:docs`, the integration suites `test/**/*.integration.mjs` against real boards, forwarders and stand-in harness sessions, `check:dist`, and the contract and receiver suites of both boards again against the one-file build | before a change to code is committed |

**A change that touches only documents runs `check:docs` in place of the full gate.** Documents are the Markdown files,
`LICENSE` and the specs and journals; a change to anything else, the tests and the scripts included, runs `full-gate`.

The integration suites start their own boards and forwarders in temporary folders and remove them; they need no
network. The local board's suites need nothing installed but Node; the NATS board's suites also need `nats-server` on
the path, and each starts its own server, with JetStream in a temporary folder, on a port the system chooses, and
stops it. A case whose claim one board cannot make, such as a member refused when it posts as another where the
local suite's members all run as one user, is skipped with its reason on that board.

A case asserts outcomes, never durations: it waits for an event, a pass marker or an answer, and no case reads a clock
to learn how long something took. The code under test reads and waits only on the clock it is given, so a case that
needs time to pass moves a virtual clock, and no test reads the machine's clock or sleeps a fixed time.

No case carries a time limit of its own. Every wait ends at one watchdog, five minutes by default, failing with what it
waited for; every case and hook ends at four times that, however its file is run. A loaded machine raises the
watchdog with `BOARD_TEST_WATCHDOG_MS`. Every process a test starts runs under a supervisor that ends it with the
test's file, even when that file is killed from outside.

Setting `BOARD_COMMANDS_FROM=dist` runs any suite against the one-file build instead of `bin/`, copied into a
temporary folder with nothing beside it, which is how `full-gate` shows the vendored files keep the same contract
with nothing installed.
