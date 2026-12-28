# robust-gate: journal

Goal: a failing full gate means a fault. Every case that can fail for timing, ordering, load or a shared resource is
found, and the cause such cases share is removed.

## 2026-12-28: the case of the Codex hook ended at its timeout

**Cause, a fault of the test.** The stand-in Codex ended the hook 2 s after it started it. The case then took for granted
that the receiver had made its first write by then. On a loaded machine the hook died first, so there was no record to
close to writes.

**Reproduced:** a timeout of 0.15 s gives the gate's own `ENOENT … chmod …/critic/.state/member`; from 0.25 s up it passes
on a machine at a load of 8 on 16 cores. 96 busy processes for a few seconds did not bring it out at 2 s.

**The failure hid a second one.** The `chmod` in the message is the cleanup's, not the case's. The cleanup threw at its first
step, so the receiver was never resumed: one stopped at 22:40 on 2026-12-27, in the gate that failed, was still there the next
morning.

- **Chosen: the case says when the timeout comes,** once it has seen the receiver stopped in its write. The stand-in holds
  no clock. Its `end()` ends the hook, itself and every receiver that watched it.
- Rejected: a longer timeout. It moves the load at which the case fails and makes every run slower.
- Seen: with the hook started 4 s late the case passes; with the record left open to writes it fails, as nothing is queued.

## 2026-12-28: how the suite is read

Six independent readers, a slice each, told to establish each finding by holding one step back until the case fails:
started forwarders; the local store and views; NATS doors; harness and command doors; flows and harness runs; the board port
suites with the fixtures everything rests on.
