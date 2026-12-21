# agy-parity journal

Goal: agy sessions have every board capability Claude Code and pi sessions have. Plan only; the build stacks on
never-silent.

## Audit (read, nothing measured)

- never-silent already plans, for agy: the event map (PreInvocation turn-started, PostInvocation in-turn, Stop
  turn-ended), the state door, the built door in `dist/`, the real-harness suite's agy file (its T5, T9, T11).
- owner-threads already plans, for agy: the prompt door, the turn-end door (transcript reader), `board ask`, the
  declared-text command (its T12). `board typed` and `board ask` are plain commands, so agy has them once it can run
  `board`.
- What neither covers is where agy differs in kind from Claude and pi, whose receivers are armed by a session-start
  event: A reachable from session start and after resume, B the run boundary (`run: none`), C session end (no
  SessionEnd), D permission for the board commands a reply needs, E the agent told who it is and how to call `board`
  (the plugin rules file has placeholders), F desktop app, G the matrix that keeps a new harness honest, H real-agy
  cases, J agy's own native inbox.

## Decisions (autonomous; the captain is not in the session)

- D1. Parity is held as data: each row states, for each capability, the mechanism or "not offered" with the reason.
  A unit test over all rows fails on a missing statement. Reason: a fifth harness is then a row, and a gap cannot
  hide in a README table.
- D2. One pure decision, "tell the agent to start its receiver now", serves every agy door (session start, first
  model call of a run, turn end). The existing turn-end decision is its third door. Reason: three doors each holding
  their own rule is the case-per-door shape the rules warn about.
- D3. The start message also carries identity: member id and the exact `board` command, from one generator shared by
  every harness. Reason: the plugin rules file cannot know the member.
- D4. The run boundary comes from the harness process identity never-silent's baseline records, not from a new
  source. Needs M3 (receiver's parent is agy).
- D5. Permission: a pure strict parse decides whether a command line is a board command as this member; PreToolUse
  allows only that. Anything not parsed cleanly is not allowed (closed by default).
- D6. agy's native swarm inbox is not a wake path unless M6 shows it wakes an idle session without keystrokes;
  never-silent already dropped a second wake path on the same grounds.
- D7. Measurements are plan tasks with named instruments (real agy in review mode), not run now: they need an
  interactive pane and tool approvals, and an approvals-skipping mode is not mine to use without leave.
- D8. Owner-threads' agy doors are a prerequisite for the owner-thread rows of the matrix, not work of this effort.

## Review round 1 (fresh reviewer, design and plan only)

Judged meaningful and incorporated: resumed-idle reach contradicted its mechanism (goal narrowed, outcome per
measurement named); observed and assumed agy facts separated; run source is a new kind, pid plus start time; session
end answered by the parent watch, proved in M3 and T7; approval rule pinned to the plugin's own path and a closed
command list; one owner for the frame wording; table rows name the check that proves them; file names reconciled;
send-back record, break passes and door test placement added; env propagation added to M3.
Pattern across findings: promises stated wider than the mechanism measured. Response: every measured-dependent claim
now states its fallback.
