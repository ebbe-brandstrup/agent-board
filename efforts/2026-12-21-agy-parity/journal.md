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

## Real-agy measurements (agy 1.6.1, owner asked for the plan to rest on observed behaviour)

Instrument: scratch workspace plugin logging every hook event (`/tmp/agent-board-agy-parity-probe/` (moved from the cache folder on cleanup), a pane in tmux,
accept-edits mode where approvals matter). Observed:

- **R1 start.** In a bare `agy`, no hook fires at launch; `SessionStart` fires at the first typed prompt
  (`lastUserInput` is that prompt). With `agy -i '<prompt>'` it fires at launch. An injected `systemMessage` at
  `SessionStart` made the agent run the background command it asked for, once, in the same turn (two runs: 2 of 2).
- **R2 resume.** `agy --continue` into an idle conversation fires no hook. The first typed prompt fires `PreInvocation`
  with `invocationNum 0` and no `SessionStart`; an injected step there was followed (the agent ran the command and a
  background `sleep`).
- **R3 processes.** Every hook's parent is the agy process. A background `run_command`'s parent is agy itself (no
  shell between). SIGTERM to agy ended its background command. `BOARD_MEMBER` and `BOARD_KEEPER` reached hooks and
  commands. A command's environment carries `ANTIGRAVITY_SOURCE_METADATA`, whose JSON holds the `conversationId`.
- **R4 approval.** A `PreToolUse` answer `{"decision":"allow"}`, with or without `permissionOverrides`, did NOT stop
  the prompt in accept-edits mode (three commands; a plain control prompted the same). `{"decision":"deny"}` did block.
  A permission rule in settings, `permissions.allow: ["command(node -e)"]` given with `--settings`, ran the command with
  no prompt, and the same rule did NOT cover a chained `…; echo X > file`, which prompted: agy's own matching is
  shell-aware. So the plugin's existing allow of the receiver command has no effect outside auto mode.
- **R5 conversations.** `/new` in a live agy process fires `SessionStart` with a new `conversationId` and the same
  parent process. Session and process are different things for agy, as `clear` makes them for Claude Code.
- **R6 swarm.** `/swarm` is agy's own orchestration of workers it forks inside one agy; its board is read by those
  workers. It has no outside producer, so it is not a wake path. Changelog only, not exercised; a producer the board
  does not own cannot be made a member of it.

Consequences: (1) reach at start exists with a launch prompt or the first typed prompt, not for a bare idle launch or
a bare idle resume, which are stated "not offered"; (2) the permission is agy's own settings rule, generated by a pure
core and delivered in the launch recipe, and the hook allow is removed as dead; no hand-written command parser;
(3) the run key is conversation id plus the agy process identity, derived alike by hooks and receiver; (4) a new
conversation in a live process starts a new run, the way Claude's `startup`/`clear` do.

## Review round 2 judged
Incorporated: run keyed by conversation plus process (finding 1, 10); one owner composing an event's result from
contributions (2); T2 builds the checker only and each task adds its row and document text (3, 12); the permission
design replaced by rules, `typed` out (4, 11); static versus per-run brief, README does not restate wording (5);
rate for model compliance, send-back fallback (6); capabilities derived from row fields and proofs named by criterion
id, directory read in the docs script (7); real case "resume, post, handed once" (8); M5 and M3 reconciled with
never-silent's measurements (9); capability list derived from the sibling efforts' tables (13). Implementation runs in
an agy session by the owner's direction.

## Plan rewritten to the measured design
Plan now has T1 record facts (no measure-first tasks), T2 checker only, T3 composer, T4 reach+brief, T5 agy door, T6 run
key, T7 permission rules, T8 real agy at N=5 rate 4/5, T9 docs, T10 record. Each task adds its row and document text.
Implementation runs in an agy session (owner's direction). Next: fresh reviewer round 3 on the committed design and plan.

## Review round 3 judged
Incorporated: approval and start instruction stated as different mechanism kinds in the table (findings 1, 3), receiver
start in the closed rule list (2), owner-threads rows enforced by the checker whichever lands second (4), capabilities
grow with tasks so every commit is green, A1 gets its own unit test, T8 baseline against pre-T5 worktree (5), A26/A27
made checkable (6), fail-open answers moved into the pure answer function, process identity a door read (7, 8),
stale PreToolUse cases deleted, A25 labelled (integration notes). Pattern: stated parity wider than mechanism; every
difference is now a visible mechanism kind.

## R7 permission rule shapes (agy 1.6.1, accept-edits, `--settings` rules)
Rules `command(echo --session abc123 hello)` and `command(echo post)`. Observed: `echo --session abc123 hello` ran
unprompted; `echo --session zzz999 hello` prompted; `echo post 'a; b $(date) "q"'` ran unprompted; `echo post x; echo y`
prompted. So an exact rule is exact, a prefix rule covers quoted metacharacters, an unquoted chain prompts. A receiver
command with `--session <id>` cannot be named before the conversation exists, so the agy session is taken from the
command environment (`conversationId` in `ANTIGRAVITY_SOURCE_METADATA`, R3): plan T4.

## Review round 4 judged
Incorporated: receiver rule unmatchable (1, plan T4), quoted metacharacters measured and A24 extended (2), recipe check
moved to the task that builds the recipe (3), checks built failing-first in the task that needs them (4), A17/A18
preserved-behaviour treatment and parent-watch wording (5), `ask` kept as owner-threads' row (6; the checker's
second-to-land rule already refuses a missing statement). Pattern: a stated approval shape wider than the case measured.

## Review round 5 judged
Incorporated: A22/A23 assert arming before the first turn end (baseline fails without injection); capability proofs name
a unit id at their commit, real id added by T9; composer adoption by later doors is a row statement; env and hook
conversation ids observed equal in the probe log (same value on 48 hook events and the command environment) and kept
as an A1 assertion; told-record is the existing send-back record; stand-in/integration cases listed; rule escaping
refuses rather than widens. Fixes add statements; no redesign.

## R7b / R8 (agy 1.6.1)
R7b: against `command(echo post)`, `&&`, `|`, `>` redirect, `&` and a two-line command each prompted; quoted `;`,
`$()` and quotes ran. R8: a background `sleep` started in a conversation was still running, parent agy, after `/new`.
Round 6 judged: stale receiver after `/new` (plan A17b: receiver ends once superseded; A25 asserts one delivery and the
old receiver gone), approval claim narrowed to prefix naming command, verb and member with the six operators measured,
A24 baseline setup noted. The "48 events" count was replaced by "the same value on every hook event" is acceptable since
it is a probe observation.

## Review round 7 judged
Incorporated: run supersession is a fact the agy door appends at start/first model call, held per process in the wake
record (receiver only reads); not-offered surfaces (desktop app, IDE, swarm) stated by a check in T10; per-criterion
invocation and baseline table; recording sanitisation keeps id equality.

## Review round 8 judged
Incorporated: supersession is part of the receiver's wait condition and A25 asserts exit with no message (A17c); the
told-record is keyed by run key so a resumed conversation under a new process is told again (A14b).

## Review round 9 judged
Incorporated: the run key task now precedes the door task (T6 run, T7 door) so the told-record has its key; T7 extends
never-silent's existing PreInvocation door through the composer instead of adding a second entry.

## Review round 10
A fresh reviewer returned "nothing meaningful remains" on the committed design and plan (ordering, references, baselines
checked). Phase exit met after the full gate.

## Cleanup of probe leftovers
Scratch plugin, probe log and environment capture moved to `/tmp/agent-board-agy-parity-probe/`; the cache folder is
removed; the scratch workspace entry is removed from agy's `trustedWorkspaces` (a backup of the file before the edit is
`/tmp/agy-settings.backup.json`). Probe conversations under `~/.gemini/antigravity-cli/brain/` are left in place.
