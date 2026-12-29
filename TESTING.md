# Testing

The package is tested in three layers, each with one rule: a **unit** test proves a rule with values, a **door** test
proves one door's translation across its real boundary, and a **flow** test proves a major flow end to end through the
shipped commands. Among the flows is one per supported harness, which runs the real installed harness with its built
door against a scripted model, in every full gate. Each claim is proven once, at the cheapest layer that can show it, so the expensive layers grow with
the number of boards, harnesses and flows rather than with the number of rules.

This file is the standard every test written or changed follows. A test or gate that does not follow a rule stated
here is recorded in [`TECH_DEBT.md`](TECH_DEBT.md), with what moves it to the rule.

## Principles

- **A rule is proven once, at the lowest layer that can decide it.** A rule decides from values, so it lives in a pure
  core, and its unit tests hand that core values and assert the value it returns. A door is tested for its
  translation, never for a second copy of the rules behind it. A flow is tested for its outcome, never for a rule's
  cases.
- **No stand-in for a part the package owns.** A core is tested with values, never over a fake board or a fake store.
  Where a core seems to need a board to be tested, its rule is still mixed with its effects, and the fix is to take
  the rule out into a pure function. No stand-in for a harness either: a harness is proven by its real installed
  version, run against a scripted model in state of the test's own. A stand-in is kept only for what the package does
  not own: the one stand-in this standard allows is a NATS connection's wire, for unit tests that count the requests a
  NATS module makes, or have the wire fail as a server cannot be made to. The fixtures that stand in for the
  package's own store are recorded in `TECH_DEBT.md`, and no other is added.
- **A case asserts outcomes, never durations.** Any rule about time (intervals, leases, bounds, pacing) is decided by a
  core on the clock it is given and proven by moving a virtual clock. A door or flow case may configure short intervals
  so its outcome arrives quickly; it waits for the event (a listen, a pass marker, an answer, a file appearing), and
  never reads the machine's clock to judge how long something took, nor sleeps a fixed time.
- **A case asserts what the board or a harness promises, never a limit.** Where one of them is documented as unable to
  do something, the case asserts only what still holds, so gaining the ability fails nothing.
- **Expensive places are built once and shared by isolation, not rebuilt per case.** A NATS server is started once
  per file and each case gets an account of its own on it; a local board is a folder per case.
- **A test counts once it has failed.** It is seen red before the code it guards exists, or, for a test of behaviour
  that already works, seen red once against a deliberate break made by hand after the work and then restored. No
  apparatus replays breaks: no driver, no registry of breaks, no mutation run.
- **A code rule is a lint rule**, never a test that reads the source.
- **A test's title names the behaviour it holds**, not the incident that revealed it. A case that proves an
  acceptance criterion carries the criterion's id in its title (A1, A13, …), at whatever layer proves it.

## Test kinds

A test's kind is its file's suffix, and nothing else.

| Kind | Suffix | What it proves | What it may touch |
| --- | --- | --- | --- |
| Unit | `*.test.mjs` | a rule: value in, value out, one core at a time | nothing outside the process: it starts no process, writes no file, opens no socket and waits on no real time; it reads a committed file at most once per run |
| Door | `*.integration.mjs` | one door's translation and wiring: a command's exit status and output; a real board through its port; a hook command fed event JSON recorded from the real harness | its own real boundary, one door at a time; the file is named for its door |
| Flow | `*.flow.mjs` | the sunshine path of one major flow, and the handling important enough to need one; for a harness, the sunshine path of every event and hand-over its row uses | the shipped commands against real boards, with `board-receive` run as a harness starts it; a harness's flow, the real installed harness in a terminal of the test's own, with its built door, against the scripted model |

**Unit purity is an import boundary that eslint checks, and review holds past it.** In a unit test, collaborators are
passed in and nothing is patched, `process.stdout` included; a reviewer holds that, since eslint does not see it.
eslint checks what a unit file, and any fixture under `test/support/values/`, imports and which globals it names: it
imports only the Node built-ins on a closed list, so a built-in nobody listed is refused; it takes only the reading
names of `node:fs` and `node:fs/promises`, by a static import; it imports nothing under `test/support/places/`; and it
names no global that opens a socket (`fetch`, `WebSocket`, `EventSource`), nor `globalThis` or `global`, which reach
them all. This catches the accidental reach for a module that writes, starts a process or dials; it is not a sandbox.
eslint also refuses the plain forms of loading code past these checks, such as a module named at run time, `require`
and `eval`, and no more: a deliberate way around them is for review to hold. Each refusal says what it refuses and
why, and, where the case belongs in another kind of file, which kind. A fixture belongs with the values it builds
(unit-safe) or with the places it builds (door and flow only), so the boundary is a rule over imports rather than a
list of files. The rule reads a file's own imports only: a unit test may still reach a process through the code it
tests, as the test of a command's output reaches the module that writes to the process's streams, and it calls only
the part that takes its collaborators as values.

**A board port suite** is one suite of cases each real board passes through its port: the local board and the NATS
board. It covers what the port promises about storage and order, and carries one case per kind of refusal a port
reports. Where a core decides a rule from what an adapter gives it, such as the grants and what a reader may see, the
suite holds one case per rule on each board, to show the adapter gives the core what it decides from; the rule's own
cases are the core's unit tests.

**A flow runs the commands from `dist/`** in the full gate, and from `bin/` while iterating. Setting
`BOARD_COMMANDS_FROM=dist` runs any suite against the one-file build instead of `bin/`, copied into a temporary folder
with nothing beside it, which shows the vendored files keep the same contract with nothing installed.

**A flow acts on the board through the shipped commands alone.** It runs them through the place fixtures and imports
nothing under `src/`, which eslint refuses, so a broken build cannot pass a flow that called the source. What sets a
board up is the fixtures', such as the NATS fixture issuing and keeping each member's credential in the test's own
process; the onboarding flow runs `board issue` and `board keep` themselves. Each flow is a file of its own under
`test/flows/`, named for its flow, with a case for each board the table below names. A flow waits on the event: a listen
with no timeout for a message it expects, a pass marker, a file the board writes. A look given a timeout is one expected
to end without a message. A flow asserts what a member or an operator sees, a command's answer or a message handed over,
and leaves each rule's cases to the unit that owns it. A NATS flow's cases share one server, each in an account of its
own, but a case that stops or restarts its server, which has a server of its own.

**A harness's flow runs the real harness, and scripts its model.** Each supported harness has a flow file named for
it, which starts the installed harness with its built door against a local board with short leases. The harness's
model is a server on the machine's loopback that answers by a script: a case decides when a turn runs, which tool it
calls and when it ends by what it types, and a message the board hands the session is answered as the board's rules
ask, so no login is used and no model turn is paid for. The harness runs in state of the test's own: its home,
configuration, sessions and trust in a folder under the system's temporary folder, an environment built from a closed
list with nothing inherited, its requests to any host but the model sent to a proxy that refuses them all, and, on
macOS, a sandbox that refuses every operation but those the harnesses are measured to need: the harness may write, and
reach a unix socket, only in the test's own folders, the null device and its own window, open no other terminal, connect
to nothing on the network but the loopback ports of the model and the proxy, serve on none, reach only the system
services on the profile's list, and read nothing in
the owner's home but what the harness, Node and the package are installed as. What one harness was measured to need
beyond that, such as a loopback port of its own to serve on or terminals it opens itself, is an allowance its row
names, and no other harness gets it. A real-system case runs plain programs
under the same profile and sees them refused a read in the home, another terminal, a write and a socket outside the
test's folders, a connection off loopback or to a loopback port it was not given, and the clipboard's and keychain's
services, and sees `ps` run, so a platform
that stops enforcing the profile fails the run rather than the harness reaching the owner's state. The case opens the
other terminal itself, and only looks the services up, so it touches nothing of the owner's even where the sandbox
fails. A harness that is not installed, and every harness on a platform with no such sandbox, is
left out, and the run names it and why. A case asserts the board's facts and the member's
state, never what the model was scripted to say, and waits for each. Every harness runs the same cases, written once
(`harnessFlow`); what a harness does differently is its row, and a case for something a harness does not offer is left
out with the reason its row gives.

**A turn is held in one of two ways, by which part of it the case is about.** Holding the model's answer keeps the turn
open for as long as a case needs, on every harness. A tool that runs until a file is written holds it where a message
is to be handed over inside the turn; such a case waits for the hand-over before it goes on, since a kill or an exit
right after a hand-over is where a message is most easily lost.

**A take-up is asserted from what the model is asked, with nobody typing.** Where a message was unread as a session
ended, the case waits until the session that takes it up has asked its model about that message, since a message that
only stands in the conversation has reached nobody. How often a message was handed over is counted from the
conversations the model is shown, never from the board's own record, and for each run apart: a message reaches a member
at least once, and each run at most once. The model's first answer after the take-up is held until the board's
undeliverable bound has passed, so a run that hands a message again does so while the case is looking. That the bound
has passed is seen on a marker, a message to a member no session serves, and never timed.

A harness's cases share its sessions in order, one file a harness, and the files run
side by side. Three cases in each are real-system cases, which only a real process can show: the harness killed outright
mid-turn, and its window closed under it, each leaving its member offline until a session that takes it up reads what
it was posted; and the harness killed outright between turns, whose waiting receiver records its end. One case asks the harness itself whether its user is
shown why the board refused a door, in the session's own window. agy has two more: messages posted without a pause, each as the
last is read, which never have a turn's end ask for a receiver, as only agy shows when it ends a turn; and a message handed over during
a model call that then fails, read with nothing typed, as only agy says at a turn's end that the turn failed. pi has one more, in `pi-extension.integration.mjs`: its print mode ends
while a receiver does not stop, which holds pi open unless the extension lets go.

**A board that accepts a connection and never answers** is a stand-in case, in `nats-doors.integration.mjs`:
`board-read`, a listen and a receiver given a `--timeout` end long before the connection lease, their output whole, `board-read` with the read kept
and the other two refused; and a forwarder, a watching recorder and a receiver told to stop while they connect to it
end, which only their processes show, as the connect holds one.

**A receiver whose ask of a kept read the board never decides** is a real-system case, in
`board-receive-command.integration.mjs`: its process ends once it has handed a message over, with the forwarder held.

**A harness's flow is the sunshine case of what is installed into it,** its plugin, hooks file or extension, which it runs
built, as the harness runs it. No other case replays a harness's session. The commands a harness's hooks run are doors
of their own: `board-receive`, `board-read`, `board-state` and `board-turn` each keep one sunshine case, fed one recorded event as
any caller feeds it, so a break in a command shows without a harness installed. That every command prints its contract
where it may is one case over the commands `package.json` names, in `command-help.integration.mjs`. Three facts of a harness are held otherwise, or not at all:

- **A harness killed above a living wrapper shell** is a stand-in case, in `claude-plugin.integration.mjs`: Linux's
  `/bin/sh` stays above the command a hook runs, and the flows run on macOS, where it does not. The process in the
  harness's place stands for that shape of the process table and nothing else.
- **A Codex hook ended at its timeout while its receiver arms** is a stand-in case, in `codex-hooks.integration.mjs`.
  [`TECH_DEBT.md`](TECH_DEBT.md) says what a real one takes.
- **An event no flow makes a harness send,** such as Claude Code's `SessionEnd` with reason `other`, is held by a unit
  case over a recording, and a change in it is not seen.

**How long a credential a NATS server takes** has two real-system cases, which only the server can show: one as long as
the issuer mints connects to a server set up as the board asks, in `nats-connection.integration.mjs`; and `board issue`
gives none longer than the line of a server set to a shorter one, while it gives a shorter credential there, in
`nats-doors.integration.mjs`.

**A post whose connection is reset as it writes its request** is a real-system case, in
`nats-connection.integration.mjs`: only a real socket shows how the client library fails a write under way. One whose
server is started again once its request is written is another, in `nats-adapter.integration.mjs`: the request outlasts
the server, and the post reaches the board again. How long a request is asked after while the board stays out of
reach is a unit case.

**A request a paused NATS server leaves unanswered** is a real-system case, in `nats-adapter.integration.mjs`: the
server's process is stopped with its connections open, the request is asked again, and it is answered once the server
goes on.

**Provisioning a NATS board that ends part way, or that meets another's** has its real-system cases in
`nats-provision.integration.mjs`, since only the server shows what each request leaves on it: cut at each request in
turn, the board is whole or its forwarder refuses it, and provisioning it again makes it whole; and one that another
provisions meanwhile ends whole.

**What a NATS server refuses a member's credential** is a real-system case for each kind of access, in
`nats-server-permissions.integration.mjs`: only the server shows that it keeps the permissions a credential carries.

**What a NATS board publishes of threads** has two real-system cases, in `nats-thread-entries.integration.mjs`: a move
recorded by a forwarder that ended before it published it, which the next publishes; and a thread with more facts than
the server gives in one answer, whose entry is then written only on the last one held. One stand-in case there puts an
entry nobody can read in a thread's place, which no program of the board's writes.

**A member with more unread than a NATS server keeps waiting for one connection** is a real-system case, in
`nats-member-operations.integration.mjs`: only the server closes the connection of one that asks for all of it at once.
The file's server keeps a stated part of the mailbox waiting, not the 64 MiB one keeps by default, so that asking for
all of it overruns the server however fast the case reads.

**An inbox on a NATS board** has one real-system case in the same file, on the same server: one of more than the server
keeps waiting for one connection, listed whole.

**A post a NATS server has not copied among the unread entries yet** is a real-system case in the same file: only the
server shows what it writes on what it copies. The case has it copy nothing more, so the wait is as long as it needs.

**More messages to a retired member than a pass returns on a NATS board** is a real-system case, in
`board-port-nats.integration.mjs`: only the server shows that each look finds what the pass before left, past the
marks of what it removed.

**What a forwarder leaves of a return on a NATS board** has two real-system cases, in
`board-port-nats.integration.mjs`, since the record and the unread entries are streams no one write changes together: an
entry left behind by a forwarder that ended after it returned the message, which the next forwarder removes; and a
message a second forwarder recorded for a member already retired, which the first returns.

**A file sent with a post** has two real-system cases, in `attach.integration.mjs`, which only a file system can show:
one sent again under the same id is the same file, and one changed since is refused with the first left as it was; and
a folder that is not there, or a source that is no file, leaves nothing copied and nothing posted.

**A receiver's end has two real-system cases of its own.** A receiver in a terminal whose owner is killed outright ends
by itself, with its member's end recorded: macOS alone shows it failing, since opening a revoked terminal again hangs
there and does not on Linux, so a green run on Linux says nothing of the hang. And a receiver sent a second hangup
after it has handled the first still records the end, on both.

**The runner is `node --test`** for every tier. It runs each file in a process of its own and runs files in parallel.
A case that leaks state into another file's cases is therefore not caught by the gate, and a fixture that holds state
for a whole run says so in the catalogue below.

**No test sends a process a crash signal** (`SIGQUIT`, `SIGABRT`, `SIGSEGV`), which the operating system answers with
a crash report, and eslint refuses one named in a test file's strings. A case that must kill a process uses `SIGKILL`
or `SIGTERM`.

**The clock is given, never read.** The code under test reads and waits only on the clock it is given. A unit case
moves a virtual clock (`test/support/values/clock.mjs`); eslint refuses a test that reads the machine's clock or a
timer, and refuses source code that reads any clock but the one it is given.

**Every wait ends at one watchdog** (`test/support/values/watchdog.mjs`), five minutes by default, and fails naming
what it waited for. No case carries a time limit of its own: every case and hook is declared through the watchdog,
which ends it at four times the watchdog however its file is run. Once a file's cases have ended, its process ends
within the watchdog, failing and naming what still held it, whatever a case or a failed cleanup left behind: a timer, a
socket, a started process, which then ends with the file. The file's own top-level `after` hooks, its
file-wide teardown, run within that same watchdog, together rather than each at four times it. A suite's `after` hook
that fails fails the file, which `node:test` on its own leaves out of a run's failures. Every cleanup a case registers
with its context's `after`, and every `after` hook of a suite and of the file, runs whatever the ones before it did, where
`node:test` on its own runs none after the first that fails. A hook or a `finally` of several steps runs them through
`allInTurn`, for the same reason. A case declared after
the cases have ended is refused, so every case is declared before any top-level `await` that follows one; a top-level
`await` before the first case is fine. Each of these bounds holds as long as the event loop gets
a turn. A loop that never gives it one, such as a core's walk answered without a timer, holds the process past any
timer in it, and only whoever runs the file can end it. A core's loop therefore runs over a value it was given, or
stops at an answer its pass already had, or, across passes, ends at the door's own wait, so only a door that keeps
giving something new, or a wait that is never stopped, keeps it going; a unit fixture that answers a loop whose end
rests on its answers also bounds how many asks it answers. A loaded machine raises the watchdog with
`BOARD_TEST_WATCHDOG_MS`.

**Every command a test runs keeps its state in a folder of the test process's own,** unless its environment names one, so
no test leaves anything in the developer's.

**Every process a test starts ends with its file**, started through `test/support/places/run-board.mjs` as the file's
own child, with a shell watcher beside it that kills it once the file's process has ended, even when that file is
killed from outside with SIGKILL or its process group is hung up, and the process ignores SIGTERM and SIGHUP, is
stopped or never yields. The process is one start of its program, not a second Node process beside it.

## Gates

`quick-gate`, `check:docs`, `check:dist` and `full-gate` are npm scripts, each run with `node --run <script>` after
`npm ci`, and each exits 0 when everything it runs holds and non-zero with the failure printed otherwise. The ship
gate is a sequence of two such runs.

| Gate | Runs | Aim | Measured | When |
| --- | --- | --- | --- | --- |
| `quick-gate` | eslint, which checks that every name the code and the tests use is defined, that nothing reads or waits on a clock but the one it is given, that only the module that makes the commands' standard streams reaches them, and the imports of a unit test and of the fixtures it may import, and the globals they name; then the unit tests, `test/**/*.test.mjs` | 15 s | 1.95 s at `7780f09`, load 18.5 → 17.2 | while iterating; on every push, in CI |
| `check:docs` | the checks on the documents: every command form `docs/cli-reference.md` gives is one a command's `--help` gives, and the other way round; every command a document shows being run names a subcommand and flags its command gives; every supervisor recipe that keeps a forwarder running starts it again at least one forwarder lease apart and never gives up, and every systemd unit that runs a forwarder sets no start limit; every JSON example parses, and a grants table in one is a table the board takes; every relative link in a Markdown file names a file or folder that exists | — | 0.99 s at `5261df5`, load 25.7 → 25.6 | on every push, in CI; alone, for a change that touches only documents; inside the full gate |
| `check:dist` | that `dist/` holds exactly what the source builds to now; `node --run build` rebuilds it | — | 0.47 s at `5261df5`, load 25.6 → 25.6 | on every push, in CI; inside the full gate |
| `full-gate` | `quick-gate`, `check:docs`, `check:dist`, the door tests `test/**/*.integration.mjs` from `bin/`, then the flows `test/**/*.flow.mjs` from `dist/`, each installed harness's among them | 90 s at a one-minute load below 16 on 16 cores | 728.27 s at `406d3ee`, with all four harnesses, load 14.7 → 24.5; 821.72 s beside 48 busy processes, load 24.5 → 130.7 | once, when an effort's work is done; its last run is on the merge's result |
| ship | `full-gate`, with every supported harness installed | as `full-gate` | as `full-gate` | at every ship |

**`full-gate` is hermetic.** It needs no network, no login and no model turns. It needs Node, `nats-server` and
`tmux` installed, and on macOS Apple's command line tools, whose Python opens the terminal the sandbox case tries. It
runs each supported harness that is installed; a harness not installed is left out, named in the run's output.

**A change that touches only documents runs `check:docs` in place of the full gate.** Documents are the Markdown
files, `LICENSE` and the specs and journals; a change to anything else, the tests and the scripts included, runs
`full-gate` once its work is done.

**Each timed gate prints its wall time as its last line**, to the hundredth of a second:

```text
quick gate wall time: <seconds> s
full gate wall time: <seconds> s
```

`quick-gate` and `full-gate` each print that line after their commands, and exit with the commands' status. The aims
are aims, not pass marks: a gate that runs longer still passes, and its time is reported with its largest remaining
cost rather than met by trimming coverage.

**A recorded time carries its revision and the one-minute load at its start and at its end.** A time taken on a busy
machine measures the machine, so a figure without its load is not recorded.

## Integration tests by change

A change runs the tests at the layer it touches, one file at a time while iterating, and the quick gate always:

- A change to a core under `src/` runs its unit tests, through the quick gate.
- A change to a door runs that door's `*.integration.mjs` file, named for it.
- A change to an adapter (`src/local/`, `src/nats/`) runs the board port suite on that board and the adapter's door
  file.
- A change to a harness row, a hook, a plugin or an extension runs that harness's flow, and the door file of each hook
  command it touches, named for the command (`board-receive`, `board-read`, `board-state`, `board-turn`). A change to an event a door
  reads also runs every door file that feeds it one.
- A change that alters what a flow observes runs that flow, from the table below.
- A change to a fixture runs every file that imports it.

| Flow | Boards |
| --- | --- |
| post and listen | local, NATS |
| forwarder down and up | local, NATS |
| forwarder failover | local, NATS |
| crash recovery | local |
| server outage | NATS |
| grants change | local, NATS |
| the recorder | local, NATS |
| could not deliver | local, NATS |
| an owner's threads | local, NATS |
| a retired member | local, NATS |
| onboarding | NATS |
| each harness run for real (`claude`, `pi`, `agy`, `codex`) | local, on macOS |

## Fixtures and traps

The fixtures live under `test/support/`, split by what they build. A fixture under `values/` builds values: it starts
no process, writes no file, opens no socket and imports nothing under `places/`, so a unit test may import it. A
fixture under `places/` builds or acts on a place, a folder, a process, a server or a board, and only door and flow
tests import it. A fixture that would build both is two fixtures, one in each.

Each fixture, with what it builds and what it costs. "Per case" is a cost paid again by every case that uses it; a
fixture that holds state across a file or a run says so.

| Fixture under `test/support/values/` | What it builds | Cost |
| --- | --- | --- |
| `watchdog.mjs` | `test`, `describe` and the hooks with the case limit, every cleanup a case or an `after` hook registers run whatever the ones before it did; `eventually` and `settles`, the waits bounded by the watchdog; ending a file's process, failing, when something still holds it one watchdog after its cases have ended | free; a wait that probes through a command run pays that run on every probe; a file that holds its process fails after one watchdog |
| `in-turn.mjs` | `allInTurn`, which runs every step of a cleanup whatever the ones before it did, and then fails with what each failed with | free |
| `clock.mjs` | `virtualClock`, `boundedClock` and `steppedClock`, clocks a case moves, the last of which says how many sleeps are under way on it and how long the longest has left, so a case knows the code has begun to wait; `systemTiming`, the machine's clock with default leases | free |
| `member-records.mjs` | the values a member record's cases share: its session and a newer one, its waiters, the harness process it names, the turn lease, times by the minute, and records written by hand | free |
| `members.mjs` | `MEMBERS` and `GRANTS`, the members the cases run with and who works with whom among them; `OWNER` and `OWNER_GRANTS`, the person who types to one of them, whom it may record; `RECORDER` and `RECORDER_GRANTS`, the recorder's member and its grants | free |
| `local/outbox-requests.mjs` | post and acknowledgement requests as a member's command writes them | free |
| `local/without-board-entry.mjs` | what a board opened in a case's own process is given so that it starts no forwarder: a running command with no `board` entry beside it | free |
| `process-states.mjs` | `stoppedInEveryThread`: whether a process is stopped, given the state of each of its threads | free |
| `record-lookup.mjs` | the board's record as a decision looks it up, over values, and a record that counts its lookups | free |
| `nats/stub-connection.mjs` | a stand-in for a NATS connection's wire, for unit tests that count requests, or whose connection fails with an error the case gives; none keeps what is written to it | free |
| `nats/ask-counter.mjs` | `askCounter`: a count of the asks a NATS store makes of its client between two reports of its progress | free |
| `self-signed.mjs` | `selfSignedCertificate`: a certificate and key for a server at 127.0.0.1, made without a program | free |
| `harness-events.mjs` | `recordingOf`: a recording of one event a harness sent a door, from `test/recordings/<harness>/<event>.json`, which names the harness's version and the run it was taken from; `harnessEvent`: a recorded event as the JSON a hook command is given on standard input, with a case's own values set over it; `homeRedacted`: a recording's text with the home folder it was taken under written as `RECORDED_HOME`, `/home/someone`, which every recording is written through | free; reads each recording once per run |
| `frames.mjs` | `frameShown`: a message of one line as a session is shown it, its header's wording for what the board verified the sender by written out by hand, with the line end its harness carries; a wording the board has none of is refused | free |
| `command-env.mjs` | `envOver`: a command's environment with a case's settings over it, the case's fixtures loaded by `NODE_OPTIONS` before the board's own rather than in its place | free |
| `submission-door.mjs` | `doorAnswering`: a stand-in for the store a post's or a read's submission asks, its forwarder live while a lease on the case's clock is; `posting` and `reading`, a submission's options on that clock, and what one asks | free |
| `named-refusals.mjs` | `isAccountedFor`: whether a failed run of a command is one its contract, as its `--help` prints it, tells of; `helpArgsFor`, the arguments that print it | free |
| `forwarder-run.mjs` | `doorOf`: a stand-in for the store a forwarder's run drives, recording what the run asks of it, with the run's options and lease length on a virtual clock | free |
| `ended-reader.mjs` | `isAnEndedReader`: whether a write to a command's standard input failed only because the command closed its end first, which a run takes as input left unread | free |
| `scripted-model/script.mjs` | `answerTo`: what the scripted model answers a turn, from whether it carries a tool's result, whether its command still runs, and its text; `holdUntil`, the text that holds a turn open until a file exists; `runCommand`, the text that has the model run an exact shell command | free |
| `scripted-model/anthropic.mjs` | `anthropicTurn` and `anthropicAnswer`: a Messages request read as a turn, and an answer written as a message or a stream of its events | free |
| `scripted-model/openai-responses.mjs` | `responsesTurn` and `responsesAnswer`: a Responses request read as a turn, and an answer written as a stream of its events, a shell call or a wait on a command still running among them | free |
| `scripted-model/gemini.mjs` | `geminiTurn` and `geminiAnswer`: a Gemini request read as a turn, and an answer written as a stream of its events | free |
| `scripted-model/hand-overs.mjs` | `shownIn`: the board's frames standing in the conversation a request carries, each time one stands; `timesHanded` and `handedPerRun`: how often a message was put into the conversation, in all and by each run; `whereShown`, where each frame of a message stood in a request, for a failure to print | free |
| `harness-setups.mjs` | `HARNESS_SETUPS`, a row per harness of how it is run against the scripted model in state of the test's own, its door installed and trusted as the README says, and what it offers the flow, each true or the reason it does not; `harnessEnvironment`, its whole environment from a closed list; `programOn`, where a program is found on a search path; `installedFiles`, the links a program is reached through and the installation it loads from | free |
| `harness-offers.mjs` | `OFFERS`, what the harness flow asks whether a harness offers; `leftOutUnlessOffered` and `leftOutWhereOffered`, a case left out by what a row says, which refuse a row that does not say | free |
| `terminal.mjs` | `terminalOn`: whether a terminal of the test's own can be made, by the `tmux` found, or why a case that needs one is left out | free |
| `command-line.mjs` | `commandLine`, the shell command line that runs a harness with exactly its environment, in the place of the shell that runs the line, under a sandbox where one is given; `sandboxProfile`, the macOS sandbox profile, refusing every operation but those a harness is measured to need, that lets it write and reach sockets only in the test's own folders, keeps it from the owner's home, from every other terminal, from every system service off its list and off every host and loopback port but those it is given | free |
| `receiver/walked.mjs` | one receiver's walk with its asks answered from values: the unread messages a look gives, the time a sleep or an empty look moves on, and each other observation as a function of what the walk has done so far; every ask but the time's logged with the time it was made at; `recorded`, the events the walk recorded on its member's record; `keptRecord`, that record as the record's own rules keep it, for the observations of who is armed and what is recorded; `presenceWith`, a member's presence as the board's `ownPresence` answers it, with a case's facts over a member's with no record; `askBound` and `eachCallCounted`, the bound on how many asks a walk is answered, for a door case's port and effects too | free |
| `agy-process.mjs` | `agyProcess`: one agy process holding several conversations, on a clock of its own: each receiver runs the real walk, each hook takes the real decisions and the records are kept by the board's own rules, while agy's own behaviour, as HARNESSES.md states it, is modelled: a turn is a run of model calls, a notice that comes meanwhile joins it, a turn's end sends back ten times at the most, a failed call reads nothing and has agy hold its notices, and a process that takes a conversation up keeps the receivers its transcript holds; an agent that answers in plain text or leaves a request for the next call; whether agy says what goes on in its conversations or nothing; what a user, a sender and agy do to it, and which conversation each message was handed to, what began each turn, how often each was sent back, and how many requests each call carried | free; a thousand steps take a fraction of a second |
| `receiver/kept-reads.mjs` | `keptHeld`: a stand-in for a member's folder of kept reads, holding the ids as values, so a case reads what is still kept | free |

| Fixture under `test/support/places/` | What it builds | Cost |
| --- | --- | --- |
| `run-board.mjs` | `runBoard`, `runCommand` and `runProcess` run a command to its end, the last two in the folder a case gives where it gives one, `startWatched` keeping what a long-lived one prints until the case reads it, the first two refusing a run that fails with no refusal its contract names and no other end recognised, such as a crash, started as `startWatched` starts a long-lived one: as the file's own child, run by `/bin/sh`, which starts a watcher that kills it once the file's process has ended and then becomes the command; `valueOf` reads the one JSON value `board` printed and gives it without its version, as `saidIn` does of any one value `board` printed, both throwing where it carries none; `textOf` reads a stream to its end as text; `stopAll` stops several processes at once, whatever one of them does, and `allInTurn` is given on from `in-turn.mjs`; `killIfStill` kills a process a case's command started rather than the case, only while its id is still held by the process recorded with its start; `endProcessTree` ends a process the case holds the id of and every process below it; `isRunning` says whether a process runs and `isStopped` whether it is stopped | each command run is one start of its program, and the first failed run of each command or subcommand in a file one more, for its `--help`, plus a shell's start and a watcher shell that sleeps until the command ends, and whatever the command opens; the unit of cost in most door cases; `isRunning` reads the process table once per call, by `sysctl` on macOS and from `/proc` on Linux, and `isStopped` runs `ps` once per call |
| `process-marker.mjs` | `tookTheMarker`: which of several processes a fixture is loaded into acts, the first to make a file, which then holds its process id | one file per use |
| `named-pipe.mjs` | `makeNamedPipe`, a named pipe a held process reads, and `letGoOfReader`, which lets that process go on once it reads | a run of `mkfifo` per pipe |
| `commands.mjs` | the path of each command, from `bin/`, or with `BOARD_COMMANDS_FROM=dist` from a copy of `dist/` in a temporary folder; `doorPath(harness)`, each door's folder, its sources with commands that run `bin/`, or with `dist` a copy of its build | one copy per file, held for the file's run |
| `scratch.mjs` | temporary folders for one file, removed after its tests | cheap |
| `pass-marker.mjs` | `afterAWholePass`, and `afterAPass` through the `post` command: two posts in turn that each answer delivered, proving every member's requests placed before were looked at by a forwarder pass, whatever the members' order | two command runs per use |
| `local/board-factory.mjs` | `newLocalBoard`: a local board in a fresh temporary folder, made and named this build's form as a first command makes it, its configuration and grants; `start()` runs a forwarder started through `run-board.mjs`; `holdDelivery`, `pauseForwarders`, `killForwarders`; `lapseForwarderLease()`, which has the lease of a stopped or killed forwarder lapse once the case is ready; `setLeases(leases)`, other lengths of time for the commands and forwarders started from then on; `present(member)`, a member's presence as a port in the case's process answers it; `handedTo(member, session)`, what the member's wake record holds as handed to a session's run, read while the message is unread; `placeRecordText(member, text)`, a text where the board keeps a member's record; a forwarder runs only between `start()` or `allowForwarders()` and `stop()`: at any other time one a command starts ends at once without a word (`no-forwarder.mjs`, loaded into the board's commands), so the command answers that none could be had; `withNoForwarder(env, scratch)`, the same for the commands of a board folder a case makes itself | per case: a folder, plus a forwarder process when started |
| `local/board-writes.mjs` | `writeInBoard` and `writeInOwnFolder`: a file a case places in a board folder or a member's own, its folders made with their modes as the board makes them | a few file operations |
| `local/started-forwarder-cases.mjs` | what the cases of a forwarder a command started wait for and look at: the one forwarder that runs and holds the lease, a successor, a post to the critic delivered, the critic's views read without starting a forwarder, a fixture loaded into the board's commands and the process it marked, the start outputs no forwarder has kept or removed yet, and a wait out of a lease by the file system's own times | in-process, but for a look at the processes in a board folder, as `local/started-forwarders.mjs` makes it |
| `local/forwarder-output.mjs` | the lines a forwarder has said in its output file, none while the file is not there yet, as a started forwarder makes the board's output file a moment after its lease is live | in-process |
| `local/forwarder-lease-board.mjs` | a board folder in this build's form with grants for the builder, the critic and another member, its timing on a given clock, the live holder of its forwarder lease, and the builder's posts written to its outbox | per case: a folder |
| `local/published-board.mjs` | a board whose record holds one post at commit 1, what a member reads of it through the mark, and the paths of its views | per case: a folder and a SQLite record |
| `local/board-files.mjs` | reads and writes in a local board folder: outbox files as a member writes them, and, for a case whose subject is the record itself, the posts it holds and those not yet acknowledged, read with a read-only connection of its own; `published()`, the wait until the views members read show the record's last commit | in-process SQLite; cheap |
| `local/stopped-reader.mjs` | a `board` command that stops itself inside its first read of the views (`stop-while-reading.mjs`), or once its first look at a new board folder's form finds none (`stop-at-no-form.mjs`), and a forwarder that stops itself as it is about to move the publication mark (`stop-before-mark.mjs`), each loaded into the command's process and started through `run-board.mjs`; beside them, loaded into a board's commands through `NODE_OPTIONS`, the first forwarder they start stopped once a renewal of its lease lands (`stop-in-renewal.mjs`), the first to reach the step stopped while it holds the record, in a commit or before it changes a view (`stop-in-record.mjs`), or held before it runs until the case lets it go through a named pipe (`held-first-forwarder.mjs`, which `held-forwarder.mjs` sets up, and whose `close()` leaves no held forwarder once the case ends) | a process per use, which the case resumes and ends |
| `local/damaged-record.mjs` | messages damaged in a local board's record, as the suite of damaged messages places them, and `editedInRecord`, any edit of the record as a hand makes it, with the views published from it again, and `editedAsItIs`, the same with nothing stopped, made once no other connection holds the record | in-process SQLite, and a restart of the board's forwarder per edit |
| `local/outbox-files.mjs` | `placeInOutbox`: requests placed in an outbox, many at once by staging and renaming | in-process; a full outbox is a few hundred files |
| `local/forwarder-liveness.mjs` | the board's forwarder lease where it is live now on the machine's clock; `lapseForwarderLease`, which has the lease of a stopped or killed forwarder lapse now | in-process; cheap |
| `local/started-forwarders.mjs` | the processes working in a board folder, the forwarders its commands started and whatever a command a case ran in that folder started apart from itself; ends them all | `/proc` on Linux, one `lsof` run per look elsewhere |
| `local/held-at-release.mjs` | the real `board` entry, wrapped so a forwarder ending idle waits before it lands the release of its lease until the case lets it go | per case: a folder; command runs as through `run-board.mjs` |
| `nats/server.mjs` | `natsServerPerFile`: one `nats-server` for the file that calls it, with an operator, a system account, a JWT resolver and JetStream in a temporary folder, on a port the system chooses; its `account()` is a board account of its own on that server, given to the server through the system account, with the board's stream and buckets. The server waits far longer for a connection to prove its credential than a loaded machine takes, unless the file gives it a short wait (`proofWait`), takes a protocol line as long as the board asks an installation for, unless the file gives it another (`line`), and keeps as much waiting for one connection as a server does by default, unless the file gives it another bound (`pending`). `startNatsServer`: a server of its own with one board account, for a case that stops, pauses or restarts its server, or reaches it encrypted (`tls`); its clients reach it at an address the test's process holds for the whole case (`nats/held-address.mjs`), which also gives what they published | `natsServerPerFile`: one `nats-server` process per file, held for the file's run, and an account and its provisioning per case; `startNatsServer`: a process and its provisioning per call |
| `local/decided-records.mjs` | `recordedAsDecided`: records a local board's records as one decision of its forwarder's, through the record store a forwarder decides on, with the board's forwarders stopped meanwhile, resolving once the restarted forwarder has published them; for a fact no member's request asks for; `undeliverableAppended` and `returnedAppended`, facts of either kind appended as the forwarder's pass appends them, the same way; `wakeRecordAsTheForwarderReadsIt`, a member's wake record, and `memberRecordOf`, its member record, as the forwarder's pass reads each | per use: a forwarder stopped and started again |
| `nats/administrator.mjs` | the one door by which a fixture or a case reaches a NATS server beside the board: `connectedAs`, `administratorOf` and `managerOf`, a connection as a credential's user, as the board account's own user, and JetStream's manager as that user; `asTheAccount`, work on such a connection, closed after it; `patiently`, the library's connect; each request waits until the server answers, the connection closes or the watchdog lapses, and never for a limit of the library's own; `patientTiming`, the board's timing whose connection lease outlasts the watchdog, for the board's own client where the lease is not what a case is about | one connection per use |
| `nats/held-address.mjs` | `heldAddress`: an address the test's process listens at until it is closed, which leads to a server started any number of times, each on a port of its own, and resets connections while it leads nowhere; what its clients published through it | in-process; cheap |
| `nats/decided-records.mjs` | `recordedAsDecided`: appends facts about one message to a NATS board as its forwarder appends them, under a user minted with a forwarder's permissions; for a fact no member's request asks for; `asAForwarder`, any work as such a user; `appendedAsDecided`, the same as `recordedAsDecided` with a forwarder's client a case already has; `undeliverableAppended` and `returnedAppended`, facts of either kind appended as the forwarder's pass appends them, and `wakeRecordAsTheForwarderReadsIt`, a member's wake record as that pass reads it, and `memberRecordOf`, its member record, each under such a user | per use: a user minted and one connection |
| `nats/board-factory.mjs` | `newNatsBoard`: a board in the account it is given, or on a server of its own; a grants folder, a credential and an in-process keeper per member granted; `setLeases(leases)`, other lengths of time for the commands and forwarders started from then on; `port(member)` opens the board's port as that member, under its own keeper or one the case gives, and `openPort(member)` opens one a case closes itself; `present(member)`, a member's presence as a port in the case's process answers it; `placeRecordText(member, text)`, a text where the board keeps a member's record; `grant` and `writeGrantsText` replace a grants table whole, so a forwarder never reads one half written; `start()` runs a forwarder started through `run-board.mjs` | per board: its account and provisioning, and a server where it is given no account, a credential issue and keeper per member, a forwarder process when started; the most expensive fixture |
| `nats/damaged-record.mjs` | messages the board's stream holds damaged, as the suite of damaged messages places them; headers no program of the board's writes; `asAdministrator`, a write to the server's streams as the account's own user | one connection per use |
| `nats/stream-copy.mjs` | `streamCopied`: a snapshot of a NATS board's record, taken and put back in the record's place as an administrator does with `nats stream backup` and `restore`, through the server's API, while no forwarder of the board runs | per use: the record's stream copied, and removed and restored |
| `nats/large-mailbox.mjs` | `largeMailbox`: more unread posts to a member than a server keeps waiting for one connection, recorded as the forwarder records them, for a file whose server is given `KEPT_WAITING_BYTES` as its `pending` | per use: about 48 MiB written to the server, over one connection |
| `nats/cutting-proxy.mjs` | a TCP proxy that resets a client's connection as it publishes to a given subject, and the connects that follow where a case asks for it; `portThrough`, a member's port that reaches the board through it | in-process; cheap |
| `nats/silencing-proxy.mjs` | a TCP proxy that can silence its server: what a client says still reaches it, and nothing it says reaches a client, over connections that stay open | in-process; cheap |
| `pi/slow-board.mjs` | `slowBoardAtShutdown`: an environment that makes the board slow at a pi session's end, loaded into the commands the extension runs (`pi/slow-board-command.mjs`): `board-state` recording `session_shutdown` waits until the case lets it go, and a receiver asked to stop says so and never ends on its own; the case's cleanup ends those receivers | two named pipes |
| `codex-calls.mjs` | `codexCalls`: a stand-in for the `codex` command, first on a receiver's path, which prints what `codex queue` prints and exits 0, or 101 where that output is a pipe nobody reads, and records each command line it is given with that status | a Node start per call |
| `codex-hooks.mjs` | `startCodex`: a stand-in Codex process that runs each hook it is given as Codex runs one, through `/bin/sh -c` in a process group of its own with the event on standard input, waits for it to exit and its outputs to close, ends the hook's whole process group with SIGKILL when the case says its timeout has come, and whose `end()` leaves no hook and no receiver running, though the hook it ends failed; `receiversWatching`: the receivers started apart from their hooks that watch a given process, as the host's process list names them | a Node process per stand-in; a `ps` per look |
| `recorder.mjs` | `recordOnce` and `recordWatching` run `board-recorder`; readers of its view; an in-process OTLP sink | one recorder process per call |
| `board-port-suite.mjs` | `boardPortSuite`: the board port suite, a fresh board for each case reached through ports that act as its members, run on the local board by `board-port-local.integration.mjs` and on the NATS board by `board-port-nats.integration.mjs` | per case: a board and its forwarder process; on NATS, an account on the file's server rather than a server |
| `damaged-records-suite.mjs` | `damagedRecordsSuite`: what the port promises of a message the board holds and cannot read, for each way that board's own store can hold a post damaged; `damagedUndeliverableSuite`: the undeliverable fact of such a message, and of one to a member whose record cannot be read, under a short bound; each run beside the board port suite by the same two files | as the board port suite |
| `undeliverable-suite.mjs` | `undeliverableSuite`: a message's undeliverable fact at the board's store, kept as written, one per message and none after its read at the commit boundary, and a run's hand-overs read at their first moment, another conversation's of the same process among them, run beside the board port suite by the same two files | as the board port suite |
| `returned-suite.mjs` | `returnedSuite`: the messages of a retired member that a forwarder returns, at the board's store and through the port: which a pass returns, a returned message unread nowhere and still listened to, and a member's successor given to any member, run beside the board port suite by the same two files | as the board port suite |
| `inbox-suite.mjs` | `inboxSuite`: a member's inbox through the port, who is given it, whole and unread alone, that reading it changes nothing, and its messages among a recorder's records, run beside the board port suite by the same two files | as the board port suite |
| `records-suite.mjs` | `recordsSuite`: the board's records through the port, what a reader that posts nothing is given from a position, in the board's order, and where a narrowed grant leaves its place, run beside the board port suite by the same two files | as the board port suite |
| `threads-suite.mjs` | `threadsSuite`: threads through the port, a post read back with all it was given, a post's log of facts that can happen again in its order, and one refusal of each kind, run beside the board port suite by the same two files | as the board port suite |
| `thread-reads-suite.mjs` | `threadReadsSuite`: the reads of threads through the port, a listing that follows what is recorded and the posts of one thread, run beside the board port suite by the same two files | as the board port suite |
| `members-suite.mjs` | `membersSuite`: whom a member may address through the port, with fields and states, following the grants tables with no credential issued again, run beside the board port suite by the same two files | as the board port suite |
| `a22-state.mjs` | `a22State`: the cases of a member's record through the port, its state read by every member, its writers' changes made at once, and a record only its member writes, run beside the board port suite by the same two files | as the board port suite |
| `case-boards.mjs` | what both board factories share: the wake interval a case's board has where the case gives none, `BEYOND_THE_WATCHDOG_MS`, a length no wait lasts, `LAPSES_ONLY_WHEN_TOLD`, the leases of a board on which a case about a forwarder a command starts, or one that stops, races no lease, and `beganWith`, the wait for a started forwarder's first line | free; a wait on a file per started forwarder |
| `flow-boards.mjs` | `flowBoards`: the boards a flow runs on, a local board in a folder of its own and a NATS board in an account of its own on the file's one server | as the board factories; the file's `nats-server` is started at its first NATS board and held for the file's run |
| `local/killed-mid-decision.mjs` | a local board's record as a forwarder killed mid-commit leaves it, its rollback journal hot | one Node process, which writes 8 MiB into the record before it is killed |
| `nats/installation.mjs` | `natsInstallations`: NATS installations as an operator sees them, each an account of its own on the file's one server, which may be given a shorter line (`line`), with a configuration and a grants folder, which runs `board forward` and `board keep` on it and stops them, newest first, once the case ends; `issued(member, signingSeed)` gives the line `board issue` printed, as `keep` takes it | one `nats-server` per file, an account per installation, a process per keeper and per forwarder |
| `nats/listen-waiting.mjs` | `listenWaiting`: its `waits` resolves once a member's listen waits on the board, as the server passes on its pull from the member's listener, and fails at once, naming the listen's answer, where the listen ends first | one connection as the account's own user per case |
| `real-harness/` | `installedHarness`, where a harness is installed or why its cases are left out, and `startRealHarness` (`real-harness.mjs`), the real harness in a terminal of the test's own (`terminal.mjs`, a tmux server on a socket in the test's folder, run in the foreground as the file's own child, so it and the harness end with the file, and which a case can kill outright, `killServer`, so every window's terminal goes at once; `terminalHere`, whether one can be made here or why a case is left out; a server that ends before making its socket fails at once with what tmux said), with its state seeded there, its door installed, the scripted model, which counts how often each message was handed over, and the refusing proxy on loopback (`scripted-model.mjs`), each window ended with every process below it once the file ends, and the file failed where a process running the door, such as a receiver its hook started, outlives the harness and then the board, which ends the forwarders a door started; closing the harness waits for its receivers to end with it, so none writes in the board as the board is closed; the model's `pause()`, which holds its answers, or only those to requests a case names by what they carry, and lists the turns it holds, and those the harness has given up, which is how a case knows an abort was carried out; `taskEnded`, which waits for the harness's own record that a session's last task ended, where it refuses a command typed before that; `harnessFlow` (`harness-flow.mjs`), the cases every harness runs; `whatStood` (`what-stood.mjs`), what the window, the member's record, the receivers and the model showed as a case failed, as lines for its diagnostics | per file: a tmux server, a model and a proxy server in the test's process, and a harness process with its hooks' commands per session |
| `harness/` | `pause-in-record-write.mjs` and `pause-in-wake-commit.mjs`, loaded into a receiver's process, which stop it once its first write of its member's record, or of its wake record, lands, through `pause-on-landing.mjs`; `stop-after-first-hangup.mjs`, loaded into a receiver's process, which stops it once it has handled its first SIGHUP, so a case sends the next one strictly after | free: loaded into a process a case runs |

Traps:

- A new worktree needs `npm ci` before any gate runs.
- `node --test` with no file named runs every module under `test/`, by Node's own patterns: every unit, door and flow
  file, the flows from `bin/`, and each fixture as a file of its own, some of which
  fail when run that way. Run a gate, or name the files.
- `tmux` must be on the path for a harness's flow and for every other case that runs a program in a terminal of the
  test's own, such as a receiver whose terminal's owner is killed; a harness must be installed for its cases to run.
  Each case is otherwise left out with its reason.
- `nats-server` must be on the path for the NATS doors and flows; each file starts its own servers, with JetStream in a
  temporary folder, on ports the system chooses, and stops them. The integration tests need no network.
- A case whose claim one board cannot make, such as a member refused when it posts as another where the local suite's
  members all run as one user, is skipped with its reason on that board. A case whose setup the system refuses is
  skipped the same way, with the system's refusal as its reason: Linux, where `fs.protected_hardlinks` is set, refuses
  a user a hard link to another user's file.
- Never run two full gates at once on one machine: each measures the other's load.
- Never break a file for a test's one-time break pass while a gate runs.
- A process a test starts is run by `/bin/sh`, which becomes the command, so its process id is the command's own and a
  case signals it directly. The shell may set `PWD` to the folder it runs in, and other shell variables, in the
  command's environment; the package reads none of them.
- A forwarder a board's command started is a process no case holds a handle to. Listing the processes working in the
  board folder finds it, but takes a process of its own on every look but Linux's, and a forwarder its starter kills
  can be gone before the first look. A check that none runs, or a cleanup, takes one listing. A case that waits for a
  forwarder to appear lists them only for one that holds the lease, which runs until the case ends it, and waits first
  for its live lease record. A case that needs a forwarder that has not yet written anything gives the starter a
  `board` entry of its own, which writes its process id and then runs the real one, and moves the starter's clock
  itself, so the starter gives up on it only once that id is written.
- A file whose cases have ended but whose process something still holds fails one watchdog later, five minutes by
  default, naming what held it, such as `Timeout` or `ProcessWrap`. A loop that never yields is not ended that way:
  run a file whose case may spin under an outer bound, such as `timeout`.
