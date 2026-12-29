# Todos

Short-horizon cleanups and defects in shipped code. Not roadmap items.

## The full gate fails on a heavily loaded machine

With the machine's load far above its processor count, integration cases fail that pass on their own. The hook cases of
agy and Codex miss the five seconds a hook has for the board, in `test/board-agy-hook-command.integration.mjs` and
`test/board-read-command.integration.mjs`. `test/local-views.integration.mjs` loses a race for whether a forwarder runs.
In `test/local-damaged-record.integration.mjs`, Node printed `TimeoutNegativeWarning` into a forwarder's log, which the
case reads as JSON lines. That warning says a delay below zero reached a timer, so it may be a defect that load only
exposes. Likely wherever the gate runs beside other heavy work.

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

## Two agy model calls that fail in a row can leave their session without a receiver

A model call that fails as a message arrives is recovered from: the failed turn's end asks the agent for its next receiver
again. Where the call it sends the agent back to fails as well, no more is asked, so that a model that keeps failing is not
asked for ever, and the session reads `deaf` until its user's next prompt. Shown in a simulation, not seen in a real
session. Likely only where a model error lasts over both calls.

## An agy turn's end waits without a bound for the process that files the turn to start

agy's `Stop` hook starts the process that files the turn and waits until it answers, before it records the turn's end. Where
that process starts and then neither answers nor ends, agy ends the hook at its 30 seconds, and the member reads `working` until
its turn lease has passed or its next turn begins. A bound on the wait closes it. Shown with the process held for 40 seconds, not seen
in a session. Likely only where a Node process stalls for half a minute as it starts.
