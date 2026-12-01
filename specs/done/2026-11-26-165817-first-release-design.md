# The first release of agent-board: one board agents talk through

Companion journal: [`.journals/2026-11-26-165817-first-release.md`](../../.journals/2026-11-26-165817-first-release.md).
Plan: [`2026-11-26-165817-first-release-plan.md`](2026-11-26-165817-first-release-plan.md).

## 1. The problem

Agents that work together, such as a builder and a critic or a group of any size, need to send each other messages
across harnesses (Claude Code, pi, Codex), across operating-system users, and, where an installation provides a
networked server, across machines. A message must reach an idle or a busy session without anything being typed into a
terminal pane a person may be typing in. Whether a message was delivered, read and answered, and whether its recipient
is listening, are recorded facts, not inferences. Every message and its facts are kept as a lasting record, so the
people and agents who use the board can analyse how their work runs over time.

No caller may depend on a particular messaging product. The board is **a port in its own terms**, and a messaging
system is an adapter behind it. With no configuration the board is kept in files on one machine and needs no server.
NATS with JetStream is the opt-in networked adapter.

**Anti-goals,** failures even if everything else works: a message typed into a pane; a message recorded as read when no
session saw it; a post that waits silently because nobody listens; a member able to post as another; anything that ties
a caller of the port to NATS's names; anything that needs a network when no configuration exists.

**Out of this release:** callers that adopt the board inside other tools, live checks of each harness against a real
session, a container's board, a server installation and its network, and a thread viewer's installation. The package
states what a networked installation must provide and ships no installer.

## 2. The primitive: a message and its facts

**A message is one immutable post on the board, from one member to another. Everything else about it is a fact
appended about that post: delivered, read, answered.** The board is the system of record for those facts.

- **Delivered:** the board stored the post. The sender's `post` returns only once this holds.
- **Read:** the recipient's session has the message in its context. It is written by the event in which the session
  itself shows it has the text (Claude Code's `UserPromptSubmit`, pi's `input` event, Codex's prompt hook), never by the
  receiver when the transport handed the message over.
- **Answered:** a reply post naming the message's id.

Each fact is itself a record on the board, appended and kept like a message, so `facts(id)` answers from the board's
records alone and keeps answering after every receiver and transport state is gone. Nothing is read off a consumer's
acknowledgement state.

A message belongs to a **thread**. A reply carries its parent's thread id; any other post starts a thread whose id is
its own message id. A thread is read by its id, without walking reply chains.

A **member** is anything with an identity on the board: an agent's session, a person's orchestrating session, a
service. A member's **presence** is a heartbeat with a lifetime: present while refreshed, absent once it lapses.

**One board per installation,** shared by every group that uses it. A group is a namespace inside member ids (such as
`<run>/builder`), not a board of its own. **The board keeps every record with no age limit**; anything shown or analysed
elsewhere is a view derived from it.

## 3. The parts

| Id | Part | Its one responsibility | Refuses |
| --- | --- | --- | --- |
| P-ID | **Member id** | The identity of one member, a value type. Its grammar is the intersection of every place it lands: a NATS subject token per segment, a folder per segment on the local board, and a three-segment address such as `studio/agent-board/critic`. A segment is `[A-Za-z0-9_-]+`; segments join with `/` in the id and `.` in a subject. | A value that cannot land everywhere: an empty segment, a dot, a space, `*`, `>`, a path separator inside a segment. Refused at creation, `bad-member`. |
| P-CFG | **Board configuration** | Says which adapter the installation's board is and how to reach it; for NATS, the server and the issuer, the account's public key. On either board it also holds the board's settings: `wakeInterval`, the fewest milliseconds between two wakes of a member's session, 10,000 where it sets none. One file in the user's standard configuration location (`$XDG_CONFIG_HOME/board/config.json`, else `~/.config/board/config.json`; `%APPDATA%\board\config.json` on Windows), overridden by `BOARD_CONFIG`. No file at the standard location means the local board; a `BOARD_CONFIG` naming no file is refused, so a mistyped override never picks another board. Read by the `board` command alone, so no caller knows which adapter is in use. A pure function of values: the environment, the platform and a file reader are passed in. | An adapter that does not exist, a networked adapter without its server or issuer, or a `wakeInterval` that is not a whole number of milliseconds above 0: `bad-config`. |
| P-REC | **Records** | Pure constructors and readers of the primitive: a post with its thread, a fact, and `facts(records, id)` computed from records alone. | A fact of an unknown kind; a reply whose parent is unknown to the thread lookup. |
| P-GR | **Grants** | A pure function from the tables of who works with whom to each member's permissions, closed by default: a member posts only as itself and only to the members the tables let it address; it reads its own inbox and the traffic of the members it is granted. Each adapter applies the same grants its own way. **A fault is confined to what it concerns:** a table the board refuses grants nothing and leaves the others standing, a member two tables give different users is defined by neither, and a grant naming a member no table defines grants nothing without voiding its table. Each fault is reported, naming its table, by the forwarder and in the refusal of a member it leaves undefined. | Nothing whole: what it cannot take it leaves out and reports. A request from a member the tables do not define is refused `not-granted`, naming the tables whose faults may be why. |
| P-PORT | **Board port and the `board` command** | The operations in the board's own terms: `post(from, to, text, replyTo?)` → the message id and thread once delivered; `listen(self)` → the next message, waiting, settled by its acknowledgement; `nextUnread(self, session, except?)` → the oldest message `self` has not read, the current run of `session` was not handed and `except` does not name, waiting, for a receiver; `unreadCount(self, session)` → how many more `nextUnread` would give that run now; `startRun(self, session)`, after which the session's run was handed nothing; `commitWake(self, session, ids, at, follows)`, one wake committed whole before it is made, refused whole where the run was handed one of `ids` already or the member's last wake is not the one `follows` names, so no wake lands inside the interval after another receiver's; `show(reader, id)` → one message whole; `markRead(id)`, which records the read or holds the request to record it later; `armReceiver(self, receiver)` and `armedReceiver(self)`, of which the last armed wins; `lastWake(self)`, when the member's session was last woken, which every reader after a commit sees; `heartbeat(self)`; `facts(reader, id)`; `present(id)`; `records(reader, after?)` → the posts and facts the reader may read that the read which gave the position `after` had not given, from the board's start where it is absent, with the position to go on from, each source of them (a filter of the reader's grants) read in the board's own order from its own place, so a member newly granted is read from its start, and one the reader stops reading keeps its place and is read on from there once readable again; given only to a reader whose grants let it post to no one, so only its credential carries what reading every filter takes; `mayPost(self)`, whether the grants let the member post to anyone. Beside them, `board forward` is each board's writer, the one process that writes its record, run by the installation; `board keep` holds a NATS member's credential for its session; and `issue`, `revoke` and `provision` are the installation's doors on NATS, taking their keys on standard input. On either board a post with no forwarder running is refused `no-board` at once, and a read is taken and answered `queued`; once a post's request is written, only the forwarder's decision answers it, so a post whose wait fails is answered `no-board` with its id, as one still queued. On NATS a message taken and not acknowledged comes again after the acknowledgement wait, and holds back the later ones until then. The port is a **command-line contract**: `board <subcommand>` prints one JSON value on standard output and exits 0 on success, 1 on a refusal (`{ "refused": "<code>", "why": "..." }`) and 2 on a bad invocation. Every caller, in any language, runs this one implementation, and none links a NATS client. | A post to an address it cannot resolve or is not granted; a `listen` by a member other than its credential's; a post larger than 1 MiB (`too-large`), on both adapters at the same size. A `show`, `read` or `facts` of a message the reader may not read, and a reply to one, is answered exactly as one about an id the board does not hold (`unknown-message`, `{}` and `unknown-parent`), so a member cannot learn that a message it may not read exists; a read by a reader who may read the message and is not its recipient is `not-granted`. |
| P-LOCAL | **Local adapter** | The default: the board kept on one machine. One board folder holds the board's record, a database written only by the **forwarder**, and one folder per member, which only that member writes: its outbox and its state. The forwarder reads each outbox, checks the request against the grants and decides it in one transaction, which records the post and its `delivered` fact, or the request's refusal, or nothing when its outcome is already recorded. Every command reads its answer from the record by key: `post` returns once delivered is recorded, `listen` hands over the posts to its member that the member has not acknowledged, and `facts` and `posts` query the record. `post` refuses `no-board` when no forwarder is running. Read and answered reach the record the same way, through the writer's outbox. Presence is a heartbeat file with an expiry. A member id maps to nested folders, one per segment. Two boards on one machine never read each other's folder. | A post the grants do not allow; a post with no forwarder (`no-board`); a request to an outbox already holding its bound (`outbox-full`). |
| P-NATS | **NATS adapter** | Opt-in. Carries the port over NATS with the local board's primitive: **one writer that validates**, the forwarder, run by the installation, decides members' requests by the same rules as the local forwarder, and is the only writer of the board's records; readers trust only what it wrote. A member writes its requests, each to one of a fixed set of slots named for it in a stream `REQUESTS`, so its waiting requests are bounded by the server; beside them it writes only keys of its own: its presence, its armed receiver, its wake record, and its unread entries. The board is one JetStream stream `BOARD` over `board.>` with no age limit, each record written once at a subject its identity gives it and holding the message's address (recipient, id, sender); a decision's records are written in one atomic batch, so two forwarders, or one restarted mid-pass, record each decision once. It decides the requests of every member the grants define or a fault in them names, and of every member a credential was issued to, so a member dropped from the tables is refused while its credential lasts rather than left waiting. A member reads under its grants by subject alone: the records of messages to it, from it and from the members it may read, and the refusals of its own requests, so a message it may not read is to it as no message at all; it may not ask for a stream's information, and the consumers it lists and follows through are a few named for it alone, so it can neither take another member's name nor remove another's consumer. Each such consumer is held only for the operation that made it, and every operation is bounded by its deadline, so more of a member's waits at once than it has names each still settle by their timeout. What a member can still infer is the board's overall volume and timing: the stream sequences the server reports with what the member reads and writes count everything the board holds, though never who sent what to whom or what it says; the owner accepts this as a known limit (TECH_DEBT). One durable pull consumer per recipient, named for the member, explicit acknowledgement, acknowledgement wait 30 s; presence in a key-value bucket `presence`, each heartbeat saying until when it lasts, judged against the reader's clock; each forwarder's liveness record in a bucket `forwarders`, judged the same way; unread as a bucket the server fills from the posts, so a receiver's cost follows its member's unread messages and never its history. An installation's server takes a `max_payload` of 8 MiB, a request's largest form, and a `max_control_line` of 64 KiB, the line that carries a member's credential. A server is reached encrypted, `tls://` or `wss://`; `nats://` and `ws://` only to a server on the same machine; a `wss://` server selects the WebSocket transport, which takes the system's certificate authorities. A `tls://` server that does not offer encryption is refused `no-board`, never reached in the clear. Every wait settles `no-board` once its connection closes; the forwarder makes its connection again, so a restarted server or a dropped network delays it rather than stopping it. Member ids to subjects, and grants to a user's publish and subscribe allow lists, are pure modules. | What the forwarder refuses, as on the local board; a post with no forwarder running (`no-board`); a request with every slot held (`outbox-full`); and the server's permissions refuse anything else. |
| P-ISS | **Issuer** | The networked adapter's credentials, with NATS's decentralized accounts: mints one member's user credential, a new user key at each issue, signed by an account signing key, bound to its member id and its grants, records the key in a bucket only the installation writes and only it and the forwarder read, and revokes a member by putting every key issued to it on the account's revocation list. The installation's own processes, the forwarder and the issuer, mint a user for themselves from the signing key they are given on standard input. A credential reaches a member's **keeper** (`board keep`) on standard input, never in a file, an argument or the environment; the keeper holds it in memory, answers on a socket only its user can reach, and signs for the member's commands, hooks included, which find it through `BOARD_KEEPER` and never hold the credential. A member never holds a signing key. | An id the tables do not define (`not-granted`, naming the tables whose faults may be why); a credential too long for one protocol line (`too-large`). |
| P-RCV | **Receiver** | One per member's session: waits on the oldest messages its member has not read, wakes the session with them through its harness's row, and keeps the heartbeat. **A wake is bounded:** it carries the oldest unread messages the session's run was not handed, as many as fit within the row's bound, and says how many more are waiting; what does not fit stays unread on the board, never in a receiver's memory. **A receiver wakes its session at most once per wake interval** (P-CFG), counted from the member's last wake, which the board holds, so the bound holds across receivers and a run of messages costs a turn per interval, never a turn per message. Each message in a wake is framed with what the board enforced and the body's length (`Message <id> on thread <thread> from <from>, <what the board verified the sender by>, <n> characters follow:`, where that is `verified by the board by its operating-system user`, `verified by the board by its credential`, or `not verified, taken by the board on the grants alone`, as the forwarder recorded with the post, the body with every line marked `\| `, then `End of message <id>.`; a header counts only where the closing line naming its id follows it), so nothing inside a body can pose as a frame to the parser or to a reader; a wake's frames stand oldest first, and the board's own unmarked line after them says how many more wait. **A receiver never settles a message itself:** a message is settled for its member by its read, which only the session's own prompt-side event writes, so a hand-over that never reached a session reaches the next session's receiver. **A wake is one fact, committed whole before it is made**: the member's **wake record**, where only the member writes, holds its last wake and what each session's current run was handed, and a receiver commits a wake to it in one write, after it has gathered the wake writing nothing and checked it still owns the member; a commit is refused whole, recording nothing, where the run was handed one of its messages already, so a receiver that ends or fails before its commit leaves nothing, and of two receivers of one run only one hands a message. A receiver never hands a run of a session a message it was already handed. **What a run was handed answers for one run of a session**, the session as one holder keeps it, such as one process of its harness, and a new run starts with none for what the session has not read, since a hand-over into a holder that has ended may have ended with it. Hand-over is at most once per run, apart from a run's start, which is not ordered against the run's other receivers, and at least once across runs and sessions, and read is written once. A receiver learns its session, and whether it starts a new run, from its harness's event or its row; whether a run wakes again therefore never depends on a read being recorded or a frame surviving its harness. **The newest receiver of a member owns it**: arming one retires the earlier, and a session's end retires its own. **An idle session stays reachable:** at its row's longest wait, a receiver whose row hands over by exiting renews itself, committing a wake of no message and waking the session with a note that needs no action and holds no frame, and the turn it starts arms the next receiver; the interval does not hold a renewal back. A harness that sets no limit never renews. A `--timeout` before the row's longest wait ends the receiver quietly, waking nothing, so no setting wakes a session more often than the interval and its harness's limit allow. Keeping the agent and its session running is the harness's job. A member with no receiver running stops being present once its heartbeat lapses. On the prompt-side event, one door writes read for each message framed in the prompt and then arms the member's next receiver. Only the member arms its own receivers. | A second live receiver for a member. |
| P-ROWS | **Harness rows** | Data, one row per harness, saying how a hand-over is made: `claude`, a hook exiting 2 with the wake on standard error, at most 50,000 bytes; `pi`, an extension's follow-up message, at most the board's largest message; `codex`, `codex queue --thread <thread> --message <text>`, at most 100,000 bytes. A row also says which of its session's events arm a receiver, the most its mechanism carries, which bounds a wake, a longer first message being handed over as its start and how to read the whole with `board show`, and the longest its receiver may wait before the harness ends it: for `claude` a minute less than the 2,147,483 s past which Claude Code's hook timer overflows and ends the hook at once; for the others none. A door a harness runs never answers in a way that blocks the harness: a refusal exits 1 with its reason on standard error. A new harness is a new row. | — |
| P-RECD | **Recorder** | `board-recorder`: a member that reads every record on the board from its start, through the port's `records`, and may post nothing, on either adapter; its grants entry reads every member it records and addresses no one, so the forwarder, and on NATS its credential, refuse its posts. It derives views, each deletable and rebuilt by reading the board again: a SQLite file `board.sqlite` beside the board, one row per message (sender, recipient, thread, time) and one per fact (its message, kind, member and time), a fact's sender, recipient and thread being its message's, by a join on the message's id, and OpenTelemetry spans, one per message, with the thread as `gen_ai.conversation.id`, sent over OTLP/HTTP to `BOARD_OTLP_ENDPOINT` where one is set, with `PHOENIX_API_KEY` as its key where set; the view holds each message's span until it is sent, so a receiver down or named only later loses none. A view is never a second record: the recorder applies records by their ids, so a record given twice changes nothing, and removing the file is the one repair. A member the recorder stops reading, by a narrowed grant or a refused grants table, keeps its place and what the view recorded of it, and is read on from there once readable again, the same on both boards. On a NATS board, which has no folder, the view's file is named. | A grant to post (`may-post`); a view that holds something the board does not, another board's view (`bad-view`). |
| P-BUILD | **The one-file build** | esbuild bundles each command into one file other tools can vendor: `dist/board.mjs`, `dist/board-receive.mjs`, `dist/board-read.mjs`, `dist/board-recorder.mjs`. | — |

### The command's forms

Tools that vendor the build call these forms, so they are the port's interface:

| Form | Prints |
| --- | --- |
| `board post --from <id> --to <id> [--reply-to <msg>] [--require-listener] <text>` (`-` reads the text from standard input) | `{ "id", "thread" }` |
| `board listen --as <id> [--timeout <ms>]` | `{ "id", "from", "thread", "text", "verifiedBy" }`, or `{ "none": true }` |
| `board read <msg> --as <id>` | `{ "read": "<msg>" }` once recorded, or `{ "read": "<msg>", "queued": true }` once the board holds the request to record it later; refuses `unknown-message` for an id the board does not hold or the reader may not read, alike, and `not-granted` for a reader who may read it and is not its recipient, with or without a forwarder |
| `board heartbeat --as <id> [--ttl <ms>]` | `{ "present": true, "until" }` |
| `board facts <msg> --as <id>` | `{ "delivered"?, "read"?, "answered"? }`; `{}` for a message the reader may not read, as for one the board does not hold |
| `board present <id>` | `{ "present": true\|false }` |
| `board posts --as <id> --from <id>` | `{ "posts": [...] }`, the posts `--from` sent that `--as` is granted to read |
| `board show <msg> --as <id>` | the message whole, as `board posts` lists a post, when `--as` is its recipient or may read its sender's posts; refuses `unknown-message` for an id the board does not hold or the reader may not read, alike |
| `board-recorder --as <id> [--view <name>] [--watch <ms>]` | `{ "recording", "view" }` first, then `{ "pass": { "recorded", "sent" } }` for one pass, or with `--watch` for each pass that did something, and `{ "stopped" }` when stopped |
| `board forward [--watch <ms>] [--grants <name>]` | `{ "forwarding": "<board folder or server>" }` first, one line per pass that changed something, `{ "grants": { "faults": [{ "table", "why" }] } }` whenever what the grants leave out changes, and `{ "stopped": "<board folder or server>" }` when stopped; on NATS, with the grants tables' folder and an account signing key on standard input |

A bad invocation prints `{ "refused": "bad-invocation", "why" }` and exits 2, so every outcome is one JSON value. A failure that is not a
refusal, such as a board folder that cannot be written, prints `{ "refused": "board-failed", "why" }` and exits 1. A
`no-board` refusal after a post's request may have been written carries the post's `id`: the request may be on the
board, where a forwarder delivers or refuses it, and `board facts` with the id shows whether it was delivered.

### How a message travels

1. A member runs `board post` to another. The sender is what the adapter enforces, not what the text claims, and the
   forwarder records with the post what it verified the sender by. The post returns the id once stored: **delivered**.
2. The recipient's receiver, waiting on its inbox or durable consumer, takes the oldest message its member has not read.
3. It hands the text over through its harness row. It acknowledges nothing: a message stays unsettled for its member
   until read, so one whose hand-over never reached a session, because the receiver or the session died, reaches the
   next receiver.
4. The session's own prompt-side event sees the text and the message id it carries, and writes **read**. A hand-over
   that never reached a session leaves read unwritten.
5. The reply names the id: **answered**.

A post to a member with no presence is delivered and waits durably; a sender that needs a live listener asks for one
with `--require-listener` and is refused `no-listener`.

### The local board's shape

- **The board's record is one database that only the forwarder writes.** Each request is decided in one
  transaction, so a decision is recorded whole or not at all, and two forwarders at once are serialised by the
  database rather than by a lock of the board's own. Nothing on disk is derived from the record, so there is nothing
  to rebuild, trust or reconcile after a crash, a restart or a second forwarder.
- **Every record's identity is given, never assigned by whoever writes it.** A post's id is the ULID its sender gives
  it; a fact's id is the message's id and the fact's kind, so a message has one delivered, one read and one answered
  whoever records them and however often. A record recorded twice keeps its first form, so a restart or two
  forwarders deciding the same request change nothing a reader sees, and a request whose outcome is already recorded
  is settled by that outcome.
- **Each member's own folder** holds its outbox and its heartbeat; only the member writes it. Everything a member asks
  of the board, an acknowledgement included, is a request in its outbox, removed once the record holds its outcome.
  The folders the board adds beside a member's segments carry a name a segment cannot have, so no member id collides
  with them. What is waiting for a member and what was refused are held in the record.
- **What one member writes costs the others nothing.** The forwarder looks only in the folders of members the grants
  define or a fault in them leaves out, takes a request only from a regular file the outbox's owner owns, and commits a pass's decisions together. A
  member's commands refuse `outbox-full` rather than write an outbox past 128 entries; the forwarder serves an outbox
  of up to 256, so one that concurrent commands left a few entries over still drains, oldest first, and it passes over
  only an outbox found fuller than that. Each pass therefore does a bounded amount of work per member. A refusal names
  what was wrong with a request, never what the file held.
- **Grants reach the forwarder as tables in the board folder's `grants` folder,** written by whoever runs the
  forwarder; the forwarder reads every table there at each pass and applies their union, closed by default, leaving
  out only what a fault concerns. A member never writes a table.
- **Where members run as distinct operating-system users,** a member's entry in a grants table names its user
  (`"user"`), and the board trusts a member's folder, its outbox and its state alike, only when that user owns it, so
  no member can make another's folder first and speak, acknowledge or keep presence through it. An entry with no user
  is taken on the grants alone, as is one naming a user another member's entry also names, and its posts are recorded
  as such, so a frame says the sender was not verified.
- **What a request asks for is settled from its own outcome:** each attempt has an id of its own, and a requester
  reads that attempt's outcome, a fact or a refusal, from the record by key. No command's cost grows with the board's
  history.
- **A post the forwarder refuses** is answered by its recorded refusal, so `post` returns the refusal (exit 1) rather
  than waiting out its bound.
- **Read and answered** reach the record through the writer's outbox. The forwarder records read once, and only from
  the message's recipient.
- **The record is readable by the board's members,** since it is shared; the command enforces read grants on
  the local board, and the server enforces them on NATS.

## 4. Acceptance criteria

Each criterion is a test in the package's suites. The contract cases are adapter-neutral: one file per criterion, each
taking a board factory, run against the local board and against NATS. A criterion's id is stable once given, and is
never renumbered or reused, so the tests and records that name one stay right; A8 and A12 name no criterion.

| Id | Claim | Scenario |
| --- | --- | --- |
| A1 | A member cannot post as another. | The critic posts as the builder: refused, and the board records nothing new. |
| A2 | A granted reader reads, and only what it is granted. | The critic reads the builder's outgoing posts; its read of a member it is not granted is refused. |
| A3 | A post made while the recipient is offline is handed over once when it listens. | Three posts with no listener; a listen yields them in order, then `{ "none": true }`. |
| A4 | Read is written only after the session has the message. | A receiver killed before its hand-over: the next receiver gets the message, and read is written once, by the read hook. A hand-over to an ended session writes no read, and the message is handed once to a new session, and once to the same session taken up again in a new process. |
| A5 | One receiver per member. | Three arms in a row leave one live receiver, the newest. |
| A6 | Each harness row hands a message over without typing. | Each row runs against a stand-in harness and delivers the framed text by its mechanism; the `codex` row runs a stand-in `codex` with the expected arguments. |
| A7 | A sender needing a live listener is refused when none is present. | The recipient's presence lapses; a post with `--require-listener` refuses `no-listener`; a plain post is delivered and waits. |
| A9 | Member ids refuse what cannot land everywhere. | `''`, `a.b`, `a b`, `*`, `>`, `a//b`, `a/`, `a\b`, a segment over 64 characters and a whole id over 255 are refused; the longest valid id posts, listens and has its facts read; `studio/agent-board/critic` maps to subject tokens and back unchanged, and to three folder segments. |
| A10 | The recorder's views are derived from the board alone. | Delete `board.sqlite`; a fresh recorder rebuilds a table equal to before. The recorder's post is refused. A recorder pointed at one board folder reads nothing of another's. |
| A11 | A thread is readable as it happens. | A thread of three messages returns in order by its thread id from the SQLite view; spans sent to a stand-in OTLP receiver carry the thread. |
| A13 | Both adapters keep one contract. | The contract suite (A1–A3, A7, A9, too-large) passes on both adapters; the case of one caller posting as another runs where the adapter can tell callers apart (NATS by credential; the local board where members are distinct operating-system users, which its owner-of-folder rule enforces and its unit cases pin); a local `post` returns only once delivered is recorded and refuses `no-board` with no forwarder; ids are distinct; a forwarder stopped mid-pass and restarted, or two forwarders at once, hand each post over once. |
| A14 | A handed-over message names its sender and what the board verified it by. | The framed text begins with the message id, thread, the sender the board enforced and what it verified the sender by: on the local board the grants alone for an entry naming no user and the operating-system user for one naming it, on NATS the credential; `show` gives the same; a header inside a body is marked as the body's. |
| A16 | A grants fault concerns only what it names. | With one table refused and one grant naming a member no table then defines, on both boards: every other member posts and reads as before; the refused table's member is refused, naming its table; the dangling grant grants nothing; the forwarder reports both. |
| A15 | An idle session stays reachable, and a wake is bounded. | A receiver at its row's longest wait renews itself with a note, and the receiver that note arms hands over a message posted afterwards; a shorter timeout ends a receiver without waking its session; a backlog larger than Claude Code's run of quick wakes reaches the session a wake's worth at a time, each within its row's bound and saying how many more wait; messages posted just after a wake reach the session together, an interval later, as they do where the wake was made by an earlier receiver; a member whose receiver has ended stops being present and `--require-listener` is refused. |
| R1 | The release is buildable and gated. | `npm ci && node --run quick-gate` runs the unit tests; `npm ci && node --run full-gate` runs every suite, the NATS-backed contract suite included, and the one-file build; tag `v0.1.0` marks the commit holding `dist/`. |

## 5. The facts the design rests on

Measured before this release on macOS with nats-server 2.15: a NATS listener needs its own consumer's information
granted, besides its subject; a JetStream round trip is a few milliseconds on one machine; Claude Code starts a turn
from a hook that exits 2 and announces that turn with `UserPromptSubmit`, carrying the text, so read can come from the
session's own event.
