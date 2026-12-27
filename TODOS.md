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

## A run of agy was handed one message twice as its session was taken up again

The full gate's real agy flow, in the case where a session's window is closed mid-turn and the session is forked, failed
once with a message handed twice by one run, where the board promises at most once by each run. It is not known whether
the board delivers twice or the case reads the hand-overs wrongly. A real double delivery would reach any agy user whose
session is closed mid-turn.
