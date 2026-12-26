---
paths:
  - 'src/nats/**'
  - 'src/local/**'
  - 'src/forwarder/**'
---

# Work whose size grows with the board

For every listing, first look and loop, say what it grows with: members, messages or grants. Then check:

- Requests for many items are sent together, in groups bounded in count and bytes. A NATS server closes a connection
  that has too much waiting for it.
- A long step in a forwarder's pass is bounded, or reports progress so that the forwarder keeps its lease.
- Keeping the lease is not enough: measure how long other members' posts wait, over a slow link too.
- The other board is checked for the same case. A step left unbounded is recorded in
  [`TECH_DEBT.md`](../../TECH_DEBT.md).
