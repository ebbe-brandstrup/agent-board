# Todos

Short-horizon cleanups and defects in shipped code. Not roadmap items.

## check:docs refuses two supervisor forms it could accept

An empty `ExecStart=`, systemd's way of clearing a command in an override, is reported as running no command of the
package, and a code-block line that mentions `<key>ProgramArguments</key>` in passing, such as a shell comment, is
reported as a job whose command cannot be read. The check refuses rather than passes what it cannot read, so each shows
as a finding, not a silent pass. Likely to matter only if a document shows either form.

## No file lists the documents, so a documents-only change cannot be named as one

`node --run check:docs` covers a change that touches only documents, and nothing states which paths those are. A
committed pattern list naming them, one pattern a line, lets a tool decide that a change is documents only. Likely to
matter at each documents-only change.

## `board agy-recipe --help` does not say the recipe allows `ask`

The recipe the command prints also allows `ask`, and its help leaves that out. Likely to matter to someone deciding
from the help alone what the recipe grants.

## An agy model call that fails as a message arrives can leave its session without a receiver

Where a receiver ends as its turn ends, the message and the board's request for the next receiver reach the model in one
call. If that call fails, the turn's end does not ask again, and the session reads `deaf` until its user's next prompt.
Shown with values, not seen in a real session. Likely only where a model error falls on that one call.

## An agy session handed ten messages without a pause stops listening

agy lets a turn-end hook send its agent back ten times before the session is next idle, and then ends the turn whatever
the hook answers. The board starts agy's next receiver by such a send-back, so a session whose turns never pause between
messages is left with none after the tenth, and reads `deaf` until its user's next prompt; senders get the undeliverable
fact. Seen on agy 1.6.4 with messages posted one after another as each was read. Likely only for a member written to
faster than it answers. The wake could ask for the next receiver itself, which spends no send-back.

## The full gate is brittle: tests fail on trees that change nothing they cover

The full gate failed twice on a branch that changes no program code, in two different integration tests: a message
counted twice in the agy flow, and `chmod` refused with `ENOENT` in the case of a Codex hook ended at its timeout while
it arms. The first was a real fault. The suite is not robust until a failing run means a fault: the second case is to be
understood, and so is every other case that depends on timing or on the order in which a program it starts does things.

## `board post --help` does not say what form `--id` takes

`--id` takes a ULID in capitals, and the help says only `--id <msg>`. A program that posts under an id of its own, to
make a repeat the same post, cannot learn the form from the command.

## The board's answers carry no version

A program that reads the answers cannot tell whether it understands their form, so it can only compare field names and
refuse what it does not know. The next release carries the version.
