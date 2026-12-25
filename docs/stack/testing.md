---
paths:
  - 'test/**'
---

# Writing a test

- Read [`TESTING.md`](../../TESTING.md) before writing or changing a test or fixture; it is the standard.
- A rule goes in a unit test of a core; a door or flow file never varies a rule.
- While iterating, name every file that feeds what changed, including every integration file that feeds a changed
  event or imports a moved export.
- A new fixture gets its row in `TESTING.md`'s catalogue.
