# Todos

Short-horizon cleanups and defects in shipped code. Not roadmap items.

## A local forwarder stopped while it renews keeps the board from any successor

A forwarder holds the claim lock for each claim and renewal. Stopped while it holds it, by a signal or a write that
stalls, it keeps the lock: its lease lapses, but a successor's claim waits on the lock with no end, so every post is
answered `queued: "no-forwarder"` until the stopped one resumes. No request is lost. It breaks the forwarder-on-demand
design's promise that a forwarder hung in its own work lets the lease lapse for another to take over, and it fails
`local-started-forwarder`'s "is delivered by a forwarder its own wait starts once the stopped one lapses…" in about
one run in twenty-five beside the full door tier, so it can fail a full gate. Stopping the forwarder only once its
claim is seen held reproduces it every time. The never-silent effort builds the fix, with a design covering every
hold a paused process can keep on the local board. Likely to matter: a forwarder whose disk write stalls, or that job
control stops, leaves its board without a forwarder until it runs again.

## check:docs refuses two supervisor forms it could accept

An empty `ExecStart=`, systemd's way of clearing a command in an override, is reported as running no command of the
package, and a code-block line that mentions `<key>ProgramArguments</key>` in passing, such as a shell comment, is
reported as a job whose command cannot be read. The check refuses rather than passes what it cannot read, so each shows
as a finding, not a silent pass. Likely to matter only if a document shows either form.
