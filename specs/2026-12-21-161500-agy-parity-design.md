# agy parity: an agy session is a member like any other

**Journal:** `efforts/2026-12-21-agy-parity/journal.md`, which holds the audit, the measurements in a real agy and the
reasons for each choice.

## 1. The problem

A Claude Code or pi session on the board is reachable from the moment it starts, because its harness fires a start
event that arms a receiver. It is told who it is, and its replies run without a prompt. An agy session differs in
kind, in four ways that all trace to what agy offers:

- It has no hook before the first prompt of a bare launch, and none at all when an idle conversation is resumed, so
  nothing can arm a receiver there.
- A conversation is not a process: `/new` starts another conversation in the same agy process, so a wake belongs to
  a conversation under a process, and nothing records that.
- A hook's answer cannot approve a command. Only agy's own permission rules do, so a reply stops at a prompt unless
  the session was started with them.
- Its plugin rules file is static, so the agent is never told which member it is.

The goal is that every capability a Claude Code or pi member has, an agy member has too, or the project says in one
place that agy does not offer it and why.

**Goals.** An agy session launched with a first prompt, and every conversation at its first model call, is reachable
and told its member and command. A reply to a board message runs without approval. A wake is handed once per
conversation per process. The capabilities, and each harness's answer to each, are data a test holds complete.

**Non-goals.** The Antigravity desktop app and IDE, which have no hooks the board can use, stay act-only and say so.
Waking an idle bare launch or idle bare resume: agy gives no event there, and typing into a terminal is not a wake
path. Using agy's own swarm: it orchestrates workers agy forks, with no outside producer.

**Anti-goals.** A branch in the core that names agy. A second copy of any rule the other harnesses share. A hand-written
command parser deciding what runs unprompted. A turn of model work spent on every typed turn to restart a receiver
that already runs.

## 2. What agy offers, as observed

Observed in a real agy session (journal, "Real-agy measurements"):

- A bare launch fires no hook until the first typed prompt. A launch with an initial prompt fires `SessionStart` at
  launch. A resumed idle conversation fires nothing; its first model call fires the model-call hooks with no
  `SessionStart`. `/new` fires `SessionStart` with a new conversation id in the same process.
- A step a start or model-call hook injects makes the agent act on it in that turn.
- Every hook's parent is the agy process, and so is a background command's. The member and keeper environment reaches
  hooks and commands, and the conversation id is in a command's environment. Ending agy ends its background commands.
- A hook's `allow` does not stop a prompt; `deny` blocks. A permission rule in agy's settings, which a launch can
  carry for one session only, approves a command by its words, and does not extend to a chained command.
- agy's swarm is internal orchestration of forked workers.

## 3. Approaches

1. **Per-gap patches in the agy door.** Quick, but rules end up in a door, and a fifth harness rediscovers each gap.
2. **A capability table as data, one pure rule per capability, doors that translate.** agy's differences become
   mechanisms in its row and doors for rules that exist once. *Recommended.*
3. **A launcher that wraps `agy`.** Reaches only sessions it launched. Rejected as the primary path; the launch recipe
   the README gives is the same thing without owning the process.

## 4. The design

**The primitive is the capability table.** Each harness row states, for each thing a member does, the mechanism that
provides it or that it is not offered, with the reason. The capabilities derive from what the sibling efforts
guarantee for every harness (their state events, doors, owner threads and declared text) and from what a member does
on the board: woken idle, woken busy, read settled, reachable at start, reachable on resume, a run known, a session
end known, told its identity, replying without approval. Where a row already holds the mechanism, such as how a run
is known, the table reads it from there and holds no second statement. A test over every row fails where a capability
is unstated, where "not offered" carries no reason, and where an offered capability names no proof; each statement
is a mechanism kind, so that "armed by the harness's own events", "armed by an instruction the agent follows" and "holds
under rules the session carries" are different, visible answers rather than one "offered"; a proof is a
check named by its criterion id. The contract document is checked against the same table.

**Parts.**

- **The reach decision** is one pure rule: given whether the member is present, whether this is the start of a
  conversation or of a run, and when the agent was last told, should the agent be told to start its receiver now. A
  new conversation always is told; a typed turn with a receiver present never is. The start door, the first model
  call and the turn end each ask it, and no door holds a variant.
- **The member brief** is one pure generator of the text the agent is handed, in two parts: the frame wording, which
  does not depend on the member and which agy's rules file is built from; and the identity, which carries the member
  and the exact command and is handed once per conversation. A command prints it, and the README points at that
  rather than restating the wording.
- **An event's answer is composed** by one pure step from the contributions each part makes to it, the brief, the
  receiver instruction, the turn events and declared text among them. A door serialises the composition into agy's
  result shape. A new part adds a contribution; no part reads another's.
- **The run** is a conversation under a process: its key is the conversation id with the agy process's id and start
  time, which hooks and receiver derive alike from their parent. A wake record keyed by it hands each wake once per
  key, whatever restarted.
- **The approval** is a set of permission rules generated by one pure rule from the commands a reply needs, in agy's
  own rule form, for the launch recipe to hand agy for the session. The commands are a closed list in the rule's
  data. agy matches them, so the project parses no command line. The plugin makes no `PreToolUse` approval, which
  agy ignores.
- **agy's door** translates its events into these rules' inputs and their answers into agy's result shapes. It
  holds no rule and fails open where the board is unreachable.

**What a new harness costs.** A row with each capability stated, and a door that translates.

**What it makes impossible.** A harness silently lacking a capability. A wake handed to a conversation that is not
the one running, since a receiver ends once a newer conversation of its process supersedes it. An approval wider than the closed list: a rule names the command, its verb and the member, and agy treats any chain, pipe, redirect, background or newline as outside it. Two doors deciding start-up differently.

## 5. Where agy stays behind, and why

Two capabilities hold on agy by a different kind of mechanism than on Claude Code and pi, and the table says so. Being
reachable at start is an instruction the agent follows, which is probabilistic, with the turn-end send-back as its
fallback, where the other harnesses arm a receiver from their own events. Replying without approval holds for a session
that carries the generated permission rules, by the launch recipe or the same rules in agy's settings, because agy
lets no hook approve a command. Declared text, `ask` and thread replies on agy are owner-threads' doors; their rows
sit in the same table, and whichever effort lands second cannot merge without stating them.

Waking an idle bare launch or idle bare resume is not offered: no event exists, the row says so, and the README
gives the launch with an initial prompt that avoids it. Reach for a resumed conversation begins at its first
model call. Neither is hidden behind a mechanism that merely mitigates it.

## 6. How it is established

The rules are tested in process, exhaustively and quickly. Each event the door handles has one sunshine case across
the real command. A few runs in a real agy, in `test/flows/agy.flow.mjs` (part of `full-gate`, running real `agy`
against the deterministic loopback scripted model), prove what the door assumes: a launch with a
prompt is told its member and starts its receiver, a resumed conversation is told at its first model call, a reply
runs unprompted under the generated rules while a chained command still prompts, and a new conversation in a live
process is handed its own wakes while the old conversation's receiver exits. The turn-end send-back remains the
fallback that restarts a receiver an agent failed to start. Accepted harness gaps (no hook on Escape, no `SessionEnd`
on `/exit` or closed window, no hook before the first prompt of a bare launch/resume, no user-visible hook output) are
recorded in `KNOWN_LIMITATIONS.md` as `AGENTS.md` requires.
