# agy parity: an agy session is a member like any other

**Journal:** `efforts/2026-12-21-agy-parity/journal.md`, which holds the audit and the reasons for each choice.

## 1. The problem

A Claude Code or pi session on the board is reachable from the moment it starts: its harness fires a session-start
event that arms a receiver, so a message posted to an idle session wakes it. An agy session is reachable only after
its first turn has ended, because agy offers no equivalent of a receiver-arming start event that survives a resume,
and the only way a background process reaches an agy agent is a command the agent itself started. Around that gap
sit smaller ones: the agent is never told which member it is or how to call `board`; its replies may stop at a
permission prompt; a wake a killed receiver had committed is never handed again; and no part of the project states
what "the same as the others" means, so a gap shows only when someone notices it.

The goal is that every capability a Claude Code or pi member has, an agy member has too, or the project says in one
place that agy does not offer it and why.

**Goals.** An idle agy session, new or resumed, is reachable without anyone typing to it. The agent knows its member
and its command from the start of every run. A reply to a board message needs no approval. A wake is handed once per
run, including the one a killed receiver had committed. The set of capabilities, and each harness's answer to each,
is data a test holds complete.

**Non-goals.** The Antigravity desktop app and IDE, which have no hooks the board can use, stay act-only and say so.
A wake path that types into the terminal. A change to how a message is framed, read or answered.

**Anti-goals.** A branch in the core that names agy. A second copy of any rule the other harnesses already share. A
turn of model work spent on every typed turn to restart a receiver that already runs. An approval granted to more
than the board's own commands.

## 2. What the audit found

Three efforts meet at agy. The state and doors of never-silent, and the owner's threads, declared text and asking
of owner-threads, are each already planned for every harness, agy included; this effort adds nothing to them and
holds agy to their results. What neither covers is where agy differs in kind:

- **Reach at start.** Claude and pi arm a receiver on their start event. agy's start event fires only for a new
  conversation, and a resume fires nothing; its only other hooks fire around model calls.
- **The run boundary.** agy's row has no source for "this run", so a wake committed by a receiver that agy stopped
  on resume is never re-handed.
- **The end of a session.** agy has no end event; a vanished session is known only from its process.
- **Permission.** The plugin approves the receiver command and nothing else; the other harnesses' guides allow the
  commands a reply uses.
- **Identity and instructions.** The plugin's rules file is static, so the agent is not told its member or the exact
  command.
- **No statement of parity.** The README's harness table is prose, so a missing capability is invisible.

## 3. Approaches

1. **Per-gap patches in the agy door.** Each gap gets its own hook handler. Quick, but it puts rules in a door and
   leaves a fifth harness to rediscover each gap.
2. **A capability table as data, one decision per capability, doors that translate.** Each row answers each
   capability with a mechanism or "not offered"; the rules sit in pure cores every door calls. agy's gaps become new
   mechanisms in its row and new doors for cores that exist once. *Recommended.*
3. **A launcher that wraps `agy` and arms the receiver itself.** Reaches a new session without a hook but only the
   sessions it launched, and leaves a resumed or hand-started session deaf. Rejected as the primary path.

## 4. The design

**The primitive is the capability table.** Each harness row says, for each thing a member does, how this harness
offers it or that it does not, with the reason. The things are: being woken idle, being woken busy, settling a read,
being reachable at start, being reachable after a resume, knowing the run, knowing the session ended, being told its
identity, replying without approval, and each door owner-threads adds. A test over every row fails where a row is
silent on a capability, and the contract document is checked against the same table, so a harness's gap is a visible
"not offered" rather than an absence.

**Parts.**

- **The reach decision** is one pure rule: given whether the member is present and what has happened this run, should
  the agent be told to start its receiver now. The turn-end door already applies a form of it; the start door and the
  first model call of a run apply the same rule. It refuses to tell an agent whose receiver is already present, so a
  typed turn costs nothing.
- **The member brief** is one pure generator of the text a harness hands its agent: member id, the exact `board`
  command, how to reply, and, when needed, the receiver command. Every harness's door delivers it by its own means;
  none writes its own wording.
- **The board-command rule** is a pure, strict reading of a command line: it answers whether the line is one board
  command, run as this member, and nothing else. Whatever it cannot read cleanly is refused, so the approval is an
  allowlist and not a pattern.
- **The run** for agy comes from the harness process identity that the member's state record already holds, so a
  receiver's wake belongs to the run of the process it was started under.
- **agy's door** translates its events into these rules' inputs and their answers into agy's result shapes. It holds
  no rule of its own and fails open when the board is unreachable.

**What a new harness costs.** A row with each capability stated, and a door that translates; no core changes.

**What it makes impossible.** A harness silently lacking a capability. An agy session reachable only until its first
resume. An approval wider than the board's own commands. Two doors that decide start-up differently.

## 5. How it is established

The cores are tested exhaustively and quickly in process. The agy door has one test across its real boundary per
event it handles. A small number of runs in a real agy, started idle, resumed, and asked to reply in review mode,
prove that the harness behaves the way the door assumes; they sit in the real-harness suite and carry no rule.

## 6. Open measurements

The design rests on four facts about agy that the plan measures before building on them: that a step injected at
session start or at a run's first model call makes the agent run its start command without being typed to; what a
run's first model call reports on a resume; that the receiver's parent process is agy and not a shell; and that the
agent's reply commands are not stopped by approval once the door allows them. A fifth, whether agy's own inbox wakes
an idle session without a keystroke, decides whether it is ever a path; it is not one until it does.
