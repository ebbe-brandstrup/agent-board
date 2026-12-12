# Working on agent-board

agent-board is one board that agents post to, listen on and read from, across harnesses, operating-system users and
machines. Every message ends in a fact the sender can read: it was read, or it could not be delivered.

## Every supported harness has the same guarantees

A harness the board supports gets every guarantee the board makes, through the same parts, and each guarantee is seen
working against a real session of that harness at every ship, not only against a stand-in.

- **A harness is data, not a branch.** It is one row in the harness table and one built door. The core never asks which
  harness it serves.
- **What a harness does not offer is recorded, not missing.** A harness with no fork has no fork to test, and the
  contract says so.
- **A harness that cannot reach a guarantee is brought to it or declared unsupported.** Declaring it unsupported removes
  its row and its door, and the README says why. A harness is never left supported with a caveat.

[`HARNESSES.md`](HARNESSES.md) is the contract: what each supported harness offers, how the board uses it, and what a
new harness must offer to be added.

## Every command and every answer explains itself

Agents learn the board by using it, not by reading its documents, so the commands carry their own contract.

- `--help` on any command or subcommand prints its whole contract: usage, what it does, what it prints, what it refuses.
- A command or subcommand run with no arguments prints the same contract and exits as a bad invocation does.
- A bad invocation's refusal carries that contract beside its `why`.
- An answer carrying a state or a fact the caller must act on says what it means in this system and what to do about
  it.
- A door a harness runs answers in its harness's shape; its help and refusals go to standard error.

A new command meets this from its first version.

## Where things are written down

- [`TESTING.md`](TESTING.md): how tests are written and reviewed here.
- [`ROADMAP.md`](ROADMAP.md): what the board is to become next.
- [`EFFORTS.md`](EFFORTS.md): the efforts that shaped it, each with its design, plan and journal.
- [`TECH_DEBT.md`](TECH_DEBT.md): known compromises, each with what would justify closing it.
