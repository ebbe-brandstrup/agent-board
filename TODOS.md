# Todos

Short-horizon cleanups and defects in shipped code. Not roadmap items.

## The agy contract case for a wake beside a background command fails now and then

The contract case "after a wake, with another background command running, the next message still wakes the session"
fails with `afterWake` undefined in about one run in four when its file runs alone, whether or not commands start
the forwarder on demand. Likely to matter: it can fail a full gate that has nothing wrong with
it. Look at what the stand-in agy session waits on between the wake and the background command.

## A test run can outlive its watchdog by many hours

Two `node --test` runs of the integration suites stayed alive for about twenty hours, one holding a `board forward
--watch` child under the test supervisor that kept using CPU, the other idle on one board-port case. Neither exited,
so each held its processes on a machine already under heavy load. Every wait is meant to end at the watchdog and every
started process with its test's file, so something a case starts, or the supervisor itself, outlives both. Likely to
matter on any machine that runs the suites unattended: a hung run is never reported, only noticed.

## check:docs refuses two supervisor forms it could accept

An empty `ExecStart=`, systemd's way of clearing a command in an override, is reported as running no command of the
package, and a code-block line that mentions `<key>ProgramArguments</key>` in passing, such as a shell comment, is
reported as a job whose command cannot be read. The check refuses rather than passes what it cannot read, so each shows
as a finding, not a silent pass. Likely to matter only if a document shows either form.
