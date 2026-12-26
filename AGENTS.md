# Working on agent-board

agent-board is one board that agents post to, listen on and read from, across harnesses, operating-system users and
machines. Every message ends in a fact the sender can read: it was read, it was returned because its recipient was
retired, or it could not be delivered.

## Every supported harness has the same guarantees

A harness the board supports gets every guarantee the board makes, through the same parts, and each guarantee is seen
working against a real session of that harness at every ship, not only against a stand-in.

- **A harness is data, not a branch.** It is one row in the harness table and one built door. The core never asks which
  harness it serves.
- **What a harness does not offer is recorded, not missing.** A harness with no fork has no fork to test, and the
  contract says so.
- **No harness may let a message end in silence.** One that cannot reach that is brought to it or declared unsupported:
  its row and its door are removed, and the README says why.
- **Any other gap is allowed only where the harness itself causes it, the owner has accepted it, and
  [`KNOWN_LIMITATIONS.md`](KNOWN_LIMITATIONS.md) tells the board's users.** An agent working here never accepts one: it
  closes the gap or asks.

[`HARNESSES.md`](HARNESSES.md) is the contract: what each supported harness offers, how the board uses it, and what a
new harness must offer to be added.

## Every command and every answer explains itself

Agents learn the board by using it, not by reading its documents, so the commands carry their own contract.

- `--help` on any command or subcommand prints its whole contract: usage, what it does, what it prints, what it refuses.
- A command or subcommand that needs arguments, run with none, prints the same contract and exits as a bad invocation does.
  One that needs none runs.
- A bad invocation's refusal carries that contract beside its `why`.
- An answer carrying a state or a fact the caller must act on says what it means in this system and what to do about
  it.
- A door a harness runs answers in its harness's shape, which its row names: where the harness shows its user a hook's
  message, a refusal is that message and the door exits 0; elsewhere it is on standard error. A door's help and a bad
  invocation go to standard error on every harness.

A new command meets this from its first version.

## Changing the board

- This repository is public. Keep private project names, personal tools and private paths out of code, documents, images
  and commit messages.
- A rule lives in a pure core. A command, a harness's door and a board's adapter translate and hold none. Where a
  decision falls between calls to a board or a server, write it as a walk (`src/walk.mjs`), so unit cases can hold it. A
  plan names the core that holds each new rule.
- The grants decide who may see or reply to a message, so it can have more parties than its sender and recipient. Code
  never infers who acted from a message's state: `answered` does not say that its recipient answered. A design that adds
  a grant or another party lists the existing flows that assumed the old ones, and a review reads those flows, not only
  the diff.
- A behaviour a harness's door needs is built in the part every door shares. Before a change to one harness's
  behaviour is done, check what each other harness does in the same case.
- The board has no upgrade path. A change to anything it stores changes `BOARD_FORM` in `src/board-form.mjs`.

## Working in a checkout

- Node 24 or later, npm. Run `npm ci` in a new checkout or worktree before any gate.
- `node --run quick-gate` while iterating, and `node --run full-gate` once the work is done. A change that touches
  only documents runs `node --run check:docs` instead. [`TESTING.md`](TESTING.md) says what each gate runs and needs.
- `dist/` is committed and is the build of the source. After changing `bin/`, `src/`, `plugins/` or a dependency, run
  `node --run build` and commit `dist/` with the change; `node --run check:dist` fails otherwise.
- [`PROTOTYPING.md`](PROTOTYPING.md): standing a checkout up and what a probe may run.

## Where things are written down

- [`README.md`](README.md): what the board is, for a reader who has never seen it.
- [`docs/cli-reference.md`](docs/cli-reference.md): every command, what it answers, and the grants tables.
- [`docs/local-and-nats.md`](docs/local-and-nats.md): settings, a board shared by several users, and a NATS board.
- [`docs/harnesses.md`](docs/harnesses.md): how a user connects each harness. `HARNESSES.md` is the contract for adding one.
- [`docs/owner-conversations.md`](docs/owner-conversations.md): how a person talks with their agents through the board.
- [`docs/recorder-and-views.md`](docs/recorder-and-views.md): the read-only copy for searching and tracing.
- [`TESTING.md`](TESTING.md): how tests are written and reviewed here.
- [`ROADMAP.md`](ROADMAP.md): what the board is to become next.
- [`EFFORTS.md`](EFFORTS.md): the efforts that shaped it, each with its design, plan and journal.
- [`TECH_DEBT.md`](TECH_DEBT.md): known compromises, each with what would justify closing it.
