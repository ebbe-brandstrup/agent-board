# Testing

The package is checked by gates, each one npm script run with `node --run <script>` after `npm ci`. Each exits 0 when
everything it runs holds, and non-zero with the failure printed otherwise.

| Gate | Runs | When |
| --- | --- | --- |
| `quick-gate` | the unit tests, `test/**/*.test.mjs`: pure cores and doors, no board running | on every push, in CI |
| `check:docs` | the checks on the documents: every command form the README gives is one a command's `--help` gives, and the other way round; every command a document shows being run names a subcommand and flags its command gives; every JSON example parses, and a grants table in one is a table the board takes; every relative link in a Markdown file names a file or folder that exists | on every push, in CI; alone, for a change that touches only documents |
| `check:dist` | that `dist/` holds exactly what the source builds to now; `node --run build` rebuilds it | on every push, in CI, and inside `full-gate` |
| `full-gate` | `quick-gate`, `check:docs`, the integration suites `test/**/*.integration.mjs` against real boards, forwarders and stand-in harness sessions, `check:dist`, and the contract and receiver suites again against the one-file build | before a change to code is committed |

**A change that touches only documents runs `check:docs` in place of the full gate.** Documents are the Markdown files,
`LICENSE` and the specs and journals; a change to anything else, the tests and the scripts included, runs `full-gate`.

The integration suites start their own boards and forwarders in temporary folders and remove them; they need no
network and nothing installed but Node. A case whose claim needs members that run as distinct operating-system users,
such as a member refused when it posts as another, is skipped with its reason where the suite's members all run as
one user.

Setting `BOARD_COMMANDS_FROM=dist` runs any suite against the one-file build instead of `bin/`, copied into a
temporary folder with nothing beside it, which is how `full-gate` shows the vendored files keep the same contract
with nothing installed.
