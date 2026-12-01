# Todos

Short-horizon cleanups and defects in shipped code. Not roadmap items.

## Timing-bound integration cases fail on a saturated machine

Cases with a time bound, such as posts staying fast while receivers wait on a member with thousands of unread
messages, fail when other work loads the machine far past its cores, and pass when run alone on a quieter one. The
full gate runs the integration files concurrently and stops at the first failing suite, so one such failure hides the
result of every later suite. Run the timing-bound files one at a time in the gate, or give each a bound measured
against the machine's own pace, so a failure under load can be told from a defect.
