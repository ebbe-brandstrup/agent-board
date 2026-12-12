# test-strategy: the case map

Every integration case and contract suite at `a95e96f` (`cb85394` plus forwarder-on-demand), classed against the strategy in [the design](2026-12-12-085249-test-strategy-design.md), with the unit tier's reading after it. Produced by reading, not by running; each move re-reads its case before it moves.

Classes: **LOGIC** (a pure core could decide it from values; names the owning src module and whether a unit test covers it),
**DOOR** (one door's translation across its real boundary), **FLOW** (end-to-end sunshine path or handling important enough),
**DUPLICATE** (another integration case already makes the claim).

## Shared fixtures in test/

| Fixture | What it builds | Cost |
| --- | --- | --- |
| `watchdog.mjs` | `eventually`/`settles` polling every 20 ms bounded by one watchdog (5 min); wraps `test`/`describe`/hooks with a case limit of 4x watchdog | Free; but polling `eventually(... board.run(...))` spawns a process per probe (see run-board) |
| `supervisor.mjs` | A node process that runs one command and SIGKILLs it when the test's lifeline fd 3 closes | **One extra node process per process any test starts** (every `board` run is 2 node starts) |
| `run-board.mjs` | `runBoard`/`runCommand`/`runProcess` run a command to its end under the supervisor, in a given `cwd` where one is passed; `startSupervised` for long-lived ones; `valueOf` parses the one JSON value | Each `board.run([...])` = supervisor node + `board` node (~2 cold Node starts, plus SQLite/NATS connect inside). This is the unit of cost in nearly every case |
| `commands.mjs` | `commandPath(name)` from `bin/`, or with `BOARD_COMMANDS_FROM=dist` a vendored copy of `dist/` in a temp folder; `agyPluginPath()`, whose folder holds the `board` entry beside `board-agy-hook` and `board-receive`, so a hook's receiver can start a forwarder | Cheap (one copy per file) |
| `scratch.mjs` | `scratchFolders(prefix)`: temp folders removed after the file | Cheap |
| `clock.mjs` | `virtualClock`/`boundedClock` (case-driven time), `steppedClock` (time moves only on `advance`, and a `sleep` resolves only once advanced past its end, so a case waits on another process without time passing) and `systemTiming` (real clock, default leases) | Free. Integration cases use `systemTiming`; the virtual and stepped clocks are only used by unit tests (`steppedClock` by `forwarder-starter.test` and `board-command.test`) |
| `pass-marker.mjs` | `afterAPass(board, marker)`: a post that answers delivered proves a whole forwarder pass happened since | One `board post` (2 processes) per use |
| `local/board-factory.mjs` `newLocalBoard` | Temp folder + config JSON, with the board's `forwarders` folder made unwritable (`0o555`) so no command can start a forwarder, except between `start()` (or `allowForwarders()`) and `stop()`/`killForwarders()`; refuses to run as root. `start()` spawns `board forward --watch 20` supervised (2 processes) and waits for its first line; `port(timing)` opens the port in-process with the real `board` entry as its starter's; `forwarderPids`, `pauseForwarders`, `stop`, `killForwarders` also reach the forwarders commands started, found by working folder (`started-forwarders.mjs`); `close()` removes the config, closes the board folder to writes and kills every process working in it before removing it; `holdDelivery` takes a SQLite write lock in-process; `pauseForwarders` SIGSTOPs | Per test: mkdtemp + chmods + one forwarder (2 procs) when started. Every `forwarderPids`/`stop`/`killForwarders`/`close` lists the board folder's processes, which on macOS is an `lsof` process per look (polled until none is left on close). Cheap relative to NATS |
| `nats/server.mjs` `startNatsServer` | Fresh operator/system/board accounts, JWT resolver, JetStream in a temp folder, `nats-server` on a system port, then `provisionBoard` (stream + KV buckets) over an admin connection | **One nats-server process per call**, plus JetStream provisioning. Used per test by every NATS-board case |
| `nats/board-factory.mjs` `newNatsBoard` | `startNatsServer` + grants folder; `grant()` issues a credential per member (`issue`, signing JWT) and starts an in-process **keeper** per member (unix socket); `start()` spawns `board forward --grants` supervised with the signing seed on stdin | Per test: nats-server + provisioning + N credential issues + N keepers (re-issued on every `grant`) + forwarder (2 procs). The most expensive fixture; `freshBoardForEachTest` builds it for **every** contract case |
| `nats/cutting-proxy.mjs` | TCP proxy that forwards a `PUB <prefix>` then withholds replies and cuts the client | In-process server; cheap |
| `nats/latency-proxy.mjs` | TCP proxy delaying every server byte by `delayMs`, counting PUBs | In-process; adds `delayMs` per request by design |
| `nats/stub-connection.mjs` | In-memory stand-in for a NATS connection (unit tests only) | Free |
| `local/board-files.mjs` `boardFiles` | Direct reads/writes in a local board folder: outbox files written as a member writes them, refusals and posts read through the record store | In-process SQLite; cheap |
| `local/outbox-files.mjs` | `postTo`, `waitingAcknowledgement`, `placeInOutbox` (stage many requests then rename into place) | In-process; cheap |
| `local/forwarder-liveness.mjs` | Forwarder records live now on the system clock | In-process; cheap |
| `local/wakes.mjs` | Generates `wakeOncePerMessage`/`wakeOncePerRun` cases (1, 2, 3 unread x condition) with a stand-in Claude session, then **waits until the member's heartbeat is renewed a whole presence interval after the call** | Per case: local board + forwarder + stand-in claude + receivers; the heartbeat wait is real time (presence lease / HEARTBEATS_PER_LEASE x2) |
| `local/started-forwarders.mjs` | `boardProcesses(folder)`: the processes whose working folder is the board folder (the forwarders commands started), from `/proc` on Linux or `lsof -a -d cwd` elsewhere; `endBoardProcesses` (SIGKILL until none is left), `signalAll`, `allEnded`, `isRunning` | One `lsof` process per look on macOS; `endBoardProcesses` and `allEnded` poll through the watchdog. Imported by `board-command.test` and `forwarder-starter.test`, so a unit file spawns through it |
| `local/fake-board-entry.mjs` `fakeBoardEntryIn`, `withoutBoardEntry` | `fakeBoardEntryIn`: a folder whose `board.mjs` **stands in for the package's own `board` entry** a starter runs a forwarder from; each run logs `{ args, told, cwd, pid }` and does what `behave` last said (write stdout/stderr, write a lease record, wait for a file, exit code). `withoutBoardEntry`: a `running` path with no entry beside it, so a board opened in-process starts no forwarder | `fakeBoardEntryIn`: writes files; each start is a real Node process. `withoutBoardEntry`: a value, free. A stand-in for one of the project's own parts, against the design's "no stand-in" principle where it replaces the real entry (`forwarder-starter.test`, `local-adapter-record.test`, `board-command.test`) |
| `local/held-at-release.mjs` `entryHeldAtRelease` | A `board.mjs` wrapper that runs the real `board` command with `fs.rm` patched, so the first forwarder after `arm()` that is about to remove its own lease record waits there until `letGo()`; commands run through it start their forwarder from it | Writes files; one Node process per command and per forwarder it starts; control through file watches. Patches a module inside the child process, the one way to hold the moment between a forwarder deciding to end idle and its record going |
| `contract/members.mjs` | `MEMBERS`, `GRANTS`, `freshBoardForEachTest` (new board + grants + started forwarder per test) | Per test: a whole board (NATS: a whole nats-server) |
| `contract/sessions.mjs` `sessionsOn`/`sessionsForEachTest` | Stand-in claude/pi/agy sessions and bare `board-receive` processes, all supervised; `codex` stand-in on PATH logging calls; `nextHandedOver` arms a codex receiver and waits up to 3 s for nothing | Per test: a whole board + forwarder; each session is supervisor + stand-in + `sh` + `board-receive` per hook run. `nextHandedOver` on an empty inbox costs `NOTHING_UNREAD_AFTER_MS` = 3 s real time |
| `contract/recorder.mjs` | `recordOnce` (runs `board-recorder` once), `recordWatching` (supervised `--watch 50`), view readers, `traceReceiver` (in-process OTLP HTTP sink) | One recorder process per call |
| `harness/stand-in-claude.mjs`, `stand-in-pi.mjs`, `stand-in-agy.mjs`, `hook.mjs`, `codex`, `clock-ahead.mjs` | Stand-in harness sessions running the real hook commands via `sh -c`, recording events as JSON lines; `codex` logs argv; `clock-ahead` jumps `Date.now` in a receiver process | Each hook run is `sh` + node `board-receive`; agy runs the plugin's hooks (more node starts per turn) |
| `receiver/memory-board.mjs` | In-memory board port for receiver unit tests | Free (unit only) |

## Contract suites (test/contract/*.mjs)

Run on both boards by `local.integration.mjs` / `nats.integration.mjs` (A1, A2, A3, A7, A9, A13, too-large, show,
forwarders, grants-faults, A10, A11) and by `local-receiver.integration.mjs` / `nats-receiver.integration.mjs`
(A4, A5, A6, A14, A15, A17). `wake-records.mjs` runs in `local-unread` and `nats-wakes`. `full-gate` runs the four
runner files a second time with `BOARD_COMMANDS_FROM=dist`. Every case below builds a whole board per test
(`freshBoardForEachTest` / `sessionsForEachTest`): on NATS that is one nats-server, provisioning, credential issue and
keepers per member, and a forwarder, per case.

Where the pure core sits: grant rules in `src/grants.mjs`; request decisions (refusal choice, threads, id-reuse,
visibility) in `src/forwarder/decisions.mjs`; post/read submission and queued/delivered in `src/forwarder/submission.mjs`;
framing and bounds in `src/receiver/frame.mjs` + `harness-rows.mjs`; wake logic in `src/receiver/receiver.mjs` +
`src/wake-record.mjs`; agy Stop in `src/agy/stop.mjs`; recorder in `src/recorder/*`. The local adapter applies
visibility in-process through `decisions.mjs`; the NATS adapter gets it from server permissions (`src/nats/permissions.mjs`),
which is the one place a "refused/hidden" claim is genuinely adapter behaviour.

### a1-sender.mjs - A1 a member cannot post as another

Both boards? Case 1 only (impersonation is a credential claim on NATS, skipped on local). Cases 2-4 are board-independent
grant rules already proved in `forwarder.test`; one board suffices for their door translation. Dist re-run adds nothing.

| Case | Class | Target / reason |
| --- | --- | --- |
| "the critic posts as the builder: refused as not-granted, and the log holds nothing new" | DOOR (NATS only) | NATS server refuses a publish to another member's request slot under the critic's credential: permissions in a real server. Skipped on local. Unit `nats-permissions.test` "a member writes nothing of the board's: only requests to its own slots, each named, and its own keys" covers the permission value, not the server's enforcement |
| "address grants: a post to a member the sender may not address is refused as not-granted, and nothing reaches the board" | LOGIC | `src/grants.mjs` + `forwarder/decisions.mjs`; covered by `forwarder.test` "a post to a member its grants do not let it address is refused as not-granted". The "nothing reaches the board" half is covered by `record-store.test` "a decision that fails records nothing of it" |
| "a post by a member that may address no one is refused as not-granted with the board's own reason" | LOGIC | `grants.mjs`/`decisions.mjs` wording; `grants.test` "a member not in the table may post to nobody and read no one else". The exact `why` text is asserted only here: add a unit assertion in `forwarder.test` |
| "an undefined sender: a post from a member the tables do not define is refused as not-granted, and nothing reaches the board" | LOGIC | `forwarder.test` "a post from a member the tables do not define is refused as not-granted" |

### a2-reads.mjs - A2 a granted reader reads, and only what it is granted

Both boards: partly (local reads the SQLite record through grants; NATS listing is bounded by subject permissions).
The refusal is board-independent on local; on NATS it is a permissions claim. Dist: nothing.

| Case | Class | Target / reason |
| --- | --- | --- |
| "a reader granted a member's traffic reads the posts that member sent" | DOOR (both) | `board posts` through each adapter's history read; the grant rule itself is `grants.test` "the critic may read the builder's traffic and not the orchestrator's". Order and fields: `record-store.test` "a recorded decision reads back by key: the post, its facts, and the posts a member sent in order" (local only). One case per board proves the listing door |
| "a read of a member's traffic the reader is not granted is refused as not-granted" | LOGIC (local) / DOOR (NATS) | `grants.test` "the builder may not read the orchestrator's traffic". Where `posts` refuses is a rule in each adapter (`local/history.mjs`, `nats/history.mjs`), not a shared core: **missing core: posts-listing permission decision** (who may list whose posts, and the refusal), then one DOOR case on NATS for the server's permission |

### a3-offline.mjs - A3 posts made while the recipient is offline are handed over once, in order

| Case | Class | Target / reason |
| --- | --- | --- |
| "three posts with no listener are yielded by three listens in order, then none" | FLOW | Sunshine post -> forwarder -> listen, per board. Order and once-only are adapter behaviour (local unacknowledged posts in SQLite, NATS consumer). `adapter.test` "listening once acknowledges the message it takes..." covers the core; `record-store.test` "a member's unacknowledged posts are those to it, in the order recorded..." covers local. Keep as the post/listen flow on both boards |

### a7-presence.mjs - A7 a member is present while its heartbeat lasts

| Case | Class | Target / reason |
| --- | --- | --- |
| "a heartbeat makes its member present until its time to live lapses" | LOGIC + DOOR | Lapse rule is `local-formats.test` "a heartbeat keeps its member present until its time to live lapses" (local) and `board-command.test` "a heartbeat without --ttl keeps its member present..."; NATS keeps `{ until }` in the presence bucket and judges it with the same lease rule (`src/lease.mjs`, `lease.test`). The rule is pure on both boards; what remains is one DOOR case per board for the store. Waits on the real clock (1 ms TTL) |
| "once presence lapses, a post to the member is delivered and waits for it" | DUPLICATE | Same claim as A3's flow (a post to an absent member is delivered and listened); presence plays no role in posting: the post path never reads presence (`src/forwarder/decisions.mjs` and `submission.mjs` take no presence input) |

### a9-ids.mjs - A9 member ids refuse what cannot land everywhere

Board-independent except the "longest id lands everywhere" claim, which is exactly about adapters (folder path length,
subject tokens). Dist: nothing.

| Case | Class | Target / reason |
| --- | --- | --- |
| "a malformed member id in any member argument is refused as bad-member with exit 1" | LOGIC | `src/member-id.mjs` + `src/forms.mjs`. Covered by `member-id.test` "a member id refuses ${text}..." and `forms.test` "a malformed member id is refused as bad-member: ${args}" and `board-command.test` "a malformed member id is a refusal, exit 1, not a bad invocation". Runs 9 ids x 8 invocations = 72 process pairs per board, the heaviest pure-logic case in the suite |
| "the longest member id posts, listens and has its facts read" | DOOR (both) | Longest id fits a folder path (local) and subject tokens/credential line (NATS). Unit `board-folder.test` "the longest member id's deepest file..." and `nats-subjects.test` "a post subject reads back to its address, the longest member ids included" cover the values; keep one DOOR case per board for the real path/server |
| "a three-segment member id posts and listens" | DUPLICATE | The longest id case already has three+ segments and round-trips post/listen/reply; `member-id.test` "a three-segment id maps to subject tokens and back unchanged" / "...three folder segments" cover the mapping |

### too-large.mjs - a post larger than 1 MiB is refused as too-large

| Case | Class | Target / reason |
| --- | --- | --- |
| "a text one byte over 1 MiB, read from standard input, is refused as too-large" | LOGIC | `src/text-limit.mjs`; `text-limit.test` "a text of exactly 1 MiB is within the limit and one byte more is refused as too-large", `adapter.test` "a post over the size limit is refused as too-large before the port is reached". The stdin `-` reading is `forms.test` "a lone - is a positional" + command door; no board needed |
| "a text of exactly 1 MiB is delivered whole" | DOOR (both) | Proves a 1 MiB post fits the transport: NATS `max_payload`/control line, local request file bound (`local-requests.test` "the largest post request a member can write ... fits"). Genuine adapter claim on NATS; keep there, local is covered by unit |

### show.mjs - board show: one message by its id, under the reader's grants

| Case | Class | Target / reason |
| --- | --- | --- |
| "its recipient, its sender and a reader granted the sender's traffic are shown the whole message" | LOGIC (local) / DOOR (NATS) | `decisions.mjs` `isShownTo`; `grants.test` "a message is shown to its recipient, its sender and a reader granted its sender's traffic, and to no one else". On NATS the server's subject permissions realise it: keep one NATS DOOR case |
| "a member neither party to the message nor granted its sender's traffic is answered exactly as for an id the board does not hold" | LOGIC (local) / DOOR (NATS) | `decisions.mjs` `messageShownTo`/`noMessage`. **No unit test of `messageShownTo` itself**; `forwarder.test` "a reply to a post its sender may not read is refused exactly as one to a post the board does not hold" covers the analogous reply path. On NATS: permission-denied must be mapped to `unknown-message` by `nats/adapter.mjs` - a door translation worth one case |
| "a message the board does not hold is refused as unknown-message" | DUPLICATE | Already asserted inside the previous case (`missing` answer, and the final `refused` check) |

### a13-delivered.mjs - A13 delivered, read and answered are facts on the board

| Case | Class | Target / reason |
| --- | --- | --- |
| "a post returns its id and thread, and the board shows it delivered" | FLOW | The post sunshine path through a live forwarder: answer shape + delivered fact. `adapter.test` "a post goes through to the port and answers with its id and thread", `records.test` "the facts of a message report it delivered...". Keep as the core post flow (could merge with A3) |
| "a post made while the board holds its delivery back returns its id and thread once delivered" | LOGIC | `forwarder/submission.mjs`: `submission.test` "a post waits however long a live forwarder takes, an hour past the old five seconds included, and answers delivered once the board holds it". Also DUPLICATE of `forwarders.mjs` "a post made while the forwarder is stopped is delivered once it goes on, not answered queued" and `local.integration` "a post waits for a forwarder that is held..." |
| "a reply carries its parent's thread and makes the parent answered" | LOGIC | `forwarder.test` "a reply carries its parent's thread, through a chain of replies" and "a reply's decision records its parent answered by it..." |
| "a reply to a message its sender may not read is refused exactly as one to a message the board does not hold, and answers nothing" | LOGIC | `forwarder.test` "a reply to a post its sender may not read is refused exactly as one to a post the board does not hold" |
| "a recipient's read is recorded once, and a read by anyone else is refused" | LOGIC (+ one DOOR for NATS read path) | `forwarder.test` "the recipient's read is recorded by the recipient under the message's read id", "a read by a member that may read the message and was not sent it is refused as not-granted...", "a read by a member that may not read the message is refused exactly as one of an id the board does not hold..."; `submission.test` "a read the board already holds is recorded, writing nothing" |
| "a read of a message the board does not hold is refused as unknown-message" | LOGIC | `forwarder.test` "...and of a message the board does not hold as unknown-message" |
| "a read by anyone but its recipient, or of a message the board does not hold, is refused while the board can record nothing" | LOGIC (local) / DOOR (NATS) | Local: `local/adapter.mjs` pre-checks via `refuseUnlessRecipient(messageShownTo(...))` before queuing - a rule applied in the adapter, shared core in `decisions.mjs`; `submission.test` "a read with no live forwarder writes its request and answers queued at once" covers queued. NATS: the pre-check reads under permissions. **Missing core: "pre-check a read before queuing"** as one function both adapters call |
| "a message the board does not hold has no facts" | LOGIC | `records.test` "a message with no facts and no reply has no times" |
| "the facts of a message its reader may not read are answered exactly as those of a message the board does not hold" | LOGIC (local) / DOOR (NATS) | Local rule is inline in `local/adapter.mjs` (`isShownTo(...) ? record.facts(id) : {}`): **missing core: facts visible to a reader** (a door holds the rule). NATS: server permission filters. No unit test |

### forwarders.mjs - A13 the forwarder writes the board, and each post reaches it once

| Case | Class | Target / reason |
| --- | --- | --- |
| "a post with no forwarder running answers queued with its id, exit 0, and is delivered once a forwarder runs" | FLOW | Forwarder down then up: the most important handling flow. `submission.test` "a post with no live forwarder writes its request and answers queued at once, without waiting" covers the decision. DUPLICATE on local of `local.integration` "a post with no forwarder running answers queued..." |
| "a post under its own id is delivered once, however often it is posted, and a different post under that id is refused id-reused" | LOGIC | `forwarder.test` "a request for a post the board already holds, from its sender, with the same text, is settled", "...is refused as id-reused, not settled"; `submission.test` "a post the board already holds settles as that post, writing nothing...", "a post under an id the board holds for ${what} is refused id-reused" |
| "a post retried under its own id with other text while it is queued is refused id-reused, and the first text is delivered" | LOGIC + DOOR | `submission.test` "a post whose request is already on the board under its id, with other content, is refused id-reused..." covers the decision; `outbox.test` "a request written under a name the outbox already holds leaves the request there as it is" (local). NATS's request-slot equivalent is adapter behaviour; keep on NATS only |
| "two forwarders running at once hand each post over once, and the board shows each delivered" | FLOW (handling) | Forwarder failover with two writers live: genuinely cross-process (local: SQLite locking; NATS: atomic batch + expected sequence). Lease logic is `forwarder-record.test`; keep one per board. Costs a real forwarder lease lapse (1 s) |
| "a forwarder killed while posts wait for it, and another started, hands every one of them over" | FLOW (handling) | Forwarder crash and replacement; keep one per board. Overlaps the previous case's setup; could be the single failover E2E |
| "a post made while the forwarder is stopped is delivered once it goes on, not answered queued" | LOGIC | `submission.test` "a post waits however long a live forwarder takes..." DUPLICATE of A13 "a post made while the board holds its delivery back..." on NATS (holdDelivery = pauseForwarders there) |

### grants-faults.mjs - a refused grants table and a grant left out concern only their own members

| Case | Class | Target / reason |
| --- | --- | --- |
| "with the lead's table refused, every other member posts and reads as before, the lead is refused naming its table, the builder's grant to the lead grants nothing, and the forwarder says both" | LOGIC + DOOR | Rules: `grants.test` "a grant naming a member no table defines grants nothing...", "${name} is refused whole...", "a member of a refused table is refused as not-granted with a reason naming that table..."; `forwarder.test` "a request from a member only a refused table defines is refused as not-granted, naming that table..."; `forwarder-run.test` "a run says what the board left out of the grants...". The DOOR part is that each forwarder re-reads its grants folder live (local folder; NATS `--grants` folder + credentials). One DOOR case per board: "a grants file changed while the forwarder runs is taken up" |
| "a member whose grants table is removed is refused as one the grants do not define, while its earlier credential lasts" | DOOR (NATS) / LOGIC (local) | On NATS the claim is that the forwarder refuses a member whose credential is still valid: credential vs grants. On local it is `forwarder.test` "a post from a member the tables do not define is refused as not-granted" |

### a10-recorder.mjs - A10 the recorder's views are derived from the board alone

| Case | Class | Target / reason |
| --- | --- | --- |
| "a view deleted is rebuilt by a fresh recorder into a table equal to the one before" | FLOW | Recorder sunshine: board -> view. `recorder.test` "one pass reads the board until it gives nothing more..." and `recorder-view.test` cover the in-memory parts; the rebuild-equal claim needs the real reader on each board (NATS history vs local SQLite). Keep one per board |
| "the recorder's post is refused, and a recorder whose member may post is refused before it reads" | LOGIC | Post refusal: `grants.test` "a member granted to address anyone may post, and one granted only to read, or not defined, may not". may-post: `recorder.test` "a recorder whose member may post is refused as may-post, and reads nothing". `local.integration` "the board gives its records only to a member that posts nothing..." is the same claim at the port |
| "a member the recorder stops reading keeps what the view recorded of it, and is read on from there once the recorder may read it again" | LOGIC + DOOR | Position logic: `position.test` "a position moved on reads back..., a source not read this time included"; `recorder.test` "a view whose newest message is from a sender the board no longer shows the recorder is kept...". On NATS the narrowing is a re-issued credential's permission: DOOR on NATS only |
| "a watching recorder goes on through a grants table the board refuses, and records that table's member again once it is put right" | LOGIC | `recorder.test` "a watching recorder says each pass that recorded something, goes on past a board it cannot reach, and says it stopped"; grants fault rules as in grants-faults. Mostly DUPLICATE of grants-faults case 1 with a recorder attached |
| "a recorder pointed at one board reads nothing of another's, and refuses that board's view" | LOGIC | `recorder.test` "a view of which the board shows the recorder no sender's newest message is refused as bad-view..." (core). Builds a **second whole board** (second nats-server) |

### a11-thread.mjs - A11 a thread is readable as it happens

| Case | Class | Target / reason |
| --- | --- | --- |
| "a thread of three posted while the recorder watches returns in order by its thread id from the view" | FLOW | Recorder watching live: post -> forwarder -> recorder `--watch` -> view. Ordering is `recorder-view.test`/`records.test`; keep as the recorder E2E on one board (two with NATS history) |
| "the spans sent to a trace receiver carry the thread, one for each message" | LOGIC + DOOR | Span content: `recorder-spans.test` "one span per message, on the trace of its thread, carrying the thread as gen_ai.conversation.id"; OTLP door: `recorder-otlp.test` "spans are posted as JSON to the endpoint itself...". Board-independent: one board suffices, or none |

### a4-read.mjs - A4 read is written only after the session has the message (receiver suite)

Receiver suites are board-independent in what they claim about framing, rows and wake decisions (all in
`src/receiver/*` over the port); what is adapter-specific is the port's `nextUnread`/`commitWake`/`markRead`/armed
receiver/presence realisation, which `wake-records.mjs` already pins on both boards through the port. The stand-in
harness flows need one board; dist re-run shows the vendored `board-receive`/`board-read`/agy plugin run, which one
sunshine wake per harness would show.

| Case | Class | Target / reason |
| --- | --- | --- |
| "a receiver killed during its hand-over leaves the message unread, and the member's next session is handed it" | FLOW (handling) | Receiver crash mid-hand-over, process kill. Core: `receiver.test` "a message handed to a session that ended unread is handed to the next session". Keep one, on one board |
| "read is written once, by the prompt that carries the message, and a read message is handed over no more" | LOGIC + DOOR | `read-door.test` "each message framed in the prompt is marked read by the session's member, in order"; `receiver.test` "a receiver never hands its session a message already handed to it...". The `board-read` codex hook door: one case |
| "a hand-over to a session that has ended writes no read, and a new session is handed the message its ended session never read, and reads it" | LOGIC | `receiver.test` "a message handed to a session that ended unread is handed to the next session" |
| "a session taken up again under its id in a new process, after its hand-over was lost with the old one, is handed the message once and reads it" | LOGIC | `receiver.test` "a receiver that starts a new run of its session is handed again what its earlier run was handed and never read, once"; `receive-door.test` "a claude receiver armed by a SessionStart that takes the session up in a new process..." |
| "the receiver a prompt arms writes read for what the prompt carries, and hands over the next message" | FLOW | Claude sunshine loop (wake -> prompt -> read + re-arm -> next wake). Keep as the claude-harness E2E; DUPLICATE in part of A6 "claude: the receiver exits 2..." |
| "a prompt that holds no message marks nothing read" | LOGIC | `read-door.test` "a prompt holding no frame marks nothing read"; `frame.test` "a prompt with no frame has no ids, and an id outside a frame is not one" |

### a5-one-receiver.mjs - A5 one receiver per member, the newest

| Case | Class | Target / reason |
| --- | --- | --- |
| "three arms in a row leave one live receiver, the newest, which alone hands the next message over" | LOGIC | `receiver.test` "a receiver that a newer one displaces while it waits hands nothing over"; `local-armed-receiver.test` "the receiver armed last is the armed one, for its member alone" |
| "of two receivers armed at once, one retires and the other alone hands the message over" | DOOR (both) | Concurrency of arming in the real store: `local-armed-receiver.test` "of receivers armed at once, exactly one is the armed one, and it stays so" (local); NATS KV has no unit equivalent. **Better as a port-level case in `wake-records.mjs`** than through stand-in sessions |
| "a receiver stopped after it armed, resuming once a newer one is armed, hands nothing over, and the newer one hands over what waits" | LOGIC | `receiver.test` "a receiver that a newer one displaces while it gathers a wake commits nothing..." |
| "a receiver stopped before it armed, resuming after its session died, does not arm, so the live session keeps its receiver" | LOGIC + DOOR | `receiver.test` "a receiver whose session has ended before it arms does not arm, so it retires no one"; the session-death detection (`src/receiver/session-parent.mjs`, parent pid) is a process door: one case |
| "a session's end retires its own receiver, which hands nothing over and leaves the message unread" | LOGIC | `receiver.test` "a receiver whose session has ended, or that is asked to stop, while it waits hands nothing over" |
| "a receiver whose session dies while it waits ends by itself, handing nothing over" | DOOR | Parent-death detection by a real process (SIGKILL of the stand-in): `session-parent.mjs`. One case, one board |
| "a message a displaced receiver is still handing over is handed over again by the newer one, and is read once" | LOGIC | `receiver.test` "a receiver whose board fails once its wake is committed still makes the wake..." + `wake-record.test` "a wake holding a message already handed to the run is refused whole, and the same message may be handed to another session" |
| "a receiver armed for a member with no inbox yet waits, and exits 0 at its timeout" | LOGIC + DOOR | `receiver.test` "a receiver with nothing unread waits out its whole timeout, and no longer, before it ends"; the "no inbox yet" part is adapter behaviour (NATS consumer absent / local outbox absent): keep on NATS |

### a6-rows.mjs - A6 each harness row hands a message over without typing

| Case | Class | Target / reason |
| --- | --- | --- |
| "claude: the receiver exits 2 with the framed text on standard error, and the receiver the prompt it wakes arms marks it read" | FLOW | Claude harness E2E. `harness-rows.test` "claude hands a message over by exiting 2 with the framed text on standard error" covers the row |
| "claude: a message larger than the row carries wakes the session with its start and the command that shows it whole, and is read" | LOGIC | `frame.test` "a message whose frame would pass a row's bound is handed over as its start and a way to read the whole of it"; `receiver.test` "a message larger than its row carries is handed over bounded, within the row's limit" |
| "pi: the receiver prints the framed text for the extension, whose follow-up message the next receiver reads from its input" | FLOW | Pi harness E2E (one per harness). `harness-rows.test` "pi hands a message over by exiting 0..." |
| "agy: the plugin has the session start a receiver, whose standard output alone wakes it, in the transcript with \\r\\n line ends, and its PostInvocation hook marks the message read" | FLOW | Agy harness E2E with the real plugin folder (`hooks.json`); `agy-hooks.test` "PostInvocation marks read..." covers the hook |
| "codex: the receiver queues each message on its session with codex queue once, and goes on until it is stopped" | FLOW | Codex harness E2E; `receiver.test` "a command row hands the unread messages over in one wake..." |
| "codex: a queue that fails is reported and not tried on that thread again, the messages after it still go, and the message stays unread for the next session" | LOGIC | `receiver.test` "a wake whose command does not exit 0 is reported failed for each message it held, is not tried on that session again..." |
| "codex: a message larger than one argument may hold is handed over as its start and the command that shows it whole" | LOGIC | `harness-rows.test` "codex queue takes a message in one argument, so its row carries at most..."; `frame.test` bound case |

### a14-frame.mjs - A14 a handed-over message names its sender and what the board verified it by

| Case | Class | Target / reason |
| --- | --- | --- |
| "the framed text begins with the message id, its thread, the sender the board enforced, that the board took it as ${withoutUser} where the sender's entry names no user, and its length, marks each line of the text as the sender's, and ends with a line closing it" | LOGIC (+ DOOR on NATS) | `frame.test` "a handed-over message is its header, each line of its text marked...", "a header says what the board verified the sender by...". What differs by board is `verifiedBy` (`credential` vs `grants-alone`), recorded by the forwarder: `forwarder.test` "the board's one rule records with a post what its adapter verified the sender by, as a NATS forwarder gives the credential". DUPLICATE of A6 claude case's `frameOf` assertion |
| "a sender whose entry names the operating-system user it runs as is framed as verified by ${withUser}, and show gives the same" | DOOR (local) / LOGIC | Local: forwarder reads the outbox owner's uid (`os-users`, `folder-owner`) - a real file-system door worth one case. `forwarder.test` "a member whose entry names a user is heard only from an outbox that user owns, and its post records the sender as verified by that user" covers the rule. NATS: credential regardless - LOGIC |
| "a text claiming another sender, or holding another message's frame, reaches the session with every line marked as the sender's, and only its own message is read" | LOGIC | `frame.test` "a header claiming a stronger verification inside a message's text is the sender's text...", "nothing inside a message's text reads as a frame to the board, however exactly it imitates one" |

### a15-wakes.mjs - A15 an idle session stays reachable, and a wake is bounded

| Case | Class | Target / reason |
| --- | --- | --- |
| "a receiver at its row's longest wait renews itself with a note that needs no action, and the receiver that note arms hands over a message posted afterwards" | LOGIC + DOOR | `receiver-wakes.test` "a receiver at its row's longest wait commits a wake of no message and hands over the note that renews it..."; the claude asyncRewake renewal loop through the stand-in is one FLOW-worthy check (needs `clock-ahead` hack). One board |
| "a timeout before the row's longest wait ends the receiver quietly, so the session is not woken" | LOGIC | `receiver-wakes.test` "a timeout before the row's longest wait ends the receiver quietly, waking nothing, whatever its row" |
| "a backlog of ${BACKLOG} messages reaches the session ${PER_WAKE} to a wake, each wake within the row's bound and saying how many more wait" | LOGIC | `receiver-wakes.test` "a backlog larger than a wake holds reaches the session in as many wakes as it needs, an interval apart..."; `frame.test` "frames fit a wake while...". 18 posts of 11 KiB + 5 wakes at 250 ms interval per board |
| "a member whose receiver no longer runs stops being present" | DUPLICATE | Same as the next describe's "a member whose armed receiver ends at its timeout is not present..." |
| "a member whose armed receiver ends at its timeout is not present once it has ended, though its lease has not run out" | LOGIC + DOOR | `receiver-presence.test` "a receiver that ends as its member's armed one withdraws the member's presence before it returns, for each way it ends". Withdrawal through each adapter's presence store: DOOR, cover in `wake-records.mjs`-style port contract instead |
| "a member whose armed receiver is stopped by SIGTERM, SIGINT or SIGHUP is not present once it has ended" | DOOR | Signal handling of the `board-receive` process: genuinely a process door; one board suffices (presence withdrawal itself is LOGIC above) |
| "a member whose receiver a newer one retired is still present once the retired one has ended, as the newer one keeps it" | LOGIC | `receiver-presence.test` "a receiver that a newer one retired leaves the member present, as the newer one keeps it" |
| "a backlog of short lines comes in a wake within the bound, with the text alone on standard output and exit 0, saying how many more wait" | LOGIC | `receiver-presence.test` "a wake of short lines stays within the agy bound counted with two-byte line ends..."; `frame.test` "a wake of short lines stays within its row's bound as its harness carries it..."; stdout shape: `receive-door.test` "an agy receiver's answer is the wake's text alone on standard output with exit 0..." |
| "a message larger than the bound is handed over bounded, with the board show command that reads it whole" | LOGIC | `receiver-presence.test` "a message larger than the agy bound is handed over bounded within it as the terminal writes it" |
| "messages posted just after a wake reach the session together in the next one, an interval later" | LOGIC | `receiver-wakes.test` "messages arriving one after another within an interval reach the session in one wake". Costs a real 5 s interval per board |
| "a receiver started just after another woke the session waits out the interval since that wake before it wakes it again" | LOGIC | `receiver-wakes.test` "a receiver does not wake its session before the interval since its last wake has passed, whichever receiver made it..."; `receive-door.test` "a receiver keeps the board's configured wake interval...". Real 5 s wait, and **the one integration assertion on a measured duration** (`calls[1].at - calls[0].at`) |

### a17-agy-stop.mjs - A17 an agy session is sent back to start a receiver exactly where none runs

| Case | Class | Target / reason |
| --- | --- | --- |
| "after a wake, with another background command running, the next message still wakes the session" | FLOW | Agy sustained loop with the real plugin: wake -> Stop continue -> re-armed receiver -> next wake. Keep one (one board) |
| "two sessions given one member keep one receiver between them, and neither takes it from the other" | LOGIC + DOOR | `agy-stop.test` "Stop sends the agent back nowhere the member is present"; presence read through the board: one board |
| "a wake that joins the turn the agent was sent back in has the next receiver started in that turn" | LOGIC | `agy-stop.test` "Stop sends the agent back again only once a receiver was armed or a prompt typed since it last did"; stand-in behaviour of agy |
| "an agent that does not start the receiver is sent back once, and once more after a prompt is typed, where agy would send it back ${noCap ? 'without end' : 'ten times'} in a turn" (x2) | LOGIC | `agy-stop.test` "Stop sends the agent back again only once a receiver was armed or a prompt typed since it last did"; `agy-hooks.test` "Stop sends the agent back once, and again only after a receiver of the member was armed or a prompt typed since" |
| "a receiver that ends before it arms has the agent sent back once, not again in the turn its ending lands in" | LOGIC | Same `agy-stop.test` case |
| "a hook in a subagent's conversation answers its nothing, so only the session itself is sent back" | LOGIC | `agy-hooks.test` "every hook in a subagent's conversation answers its nothing and opens no board" |

### wake-records.mjs - a member's unread messages and wake record, through the port

Run by `local-unread.integration.mjs` and `nats-wakes.integration.mjs` with an in-process port. This is exactly the
target shape for an adapter contract: the same claims against each adapter's real store. Both boards necessary (claims
are about `nextUnread`/`commitWake`/`unreadCount` atomicity in each store). Not in the dist re-run.

| Case | Class | Target / reason |
| --- | --- | --- |
| "the next unread is the oldest post to the member that is not read, and it stays next until it is" | DOOR (both) | Port contract over the real store |
| "a look passes over the messages it is told to, as a receiver gathering a wake does, writing nothing" | DOOR (both) | Port contract (the `except` filter lives in each adapter) |
| "a committed wake's messages are left out for that session's run alone, and the wake is the member's last" | LOGIC + DOOR | Rule: `wake-record.test` "a wake is the member's last wake, and its messages are handed to the session's run alone"; persistence through each store: DOOR |
| "the unread count of a session's run is how many posts the next unread would give it, one after another" | DOOR (both) | Port contract |
| "a wake holding a message already handed to the run is refused whole, recording nothing, and of wakes committed at once with the same message exactly one is" | DOOR (both) | Rule: `wake-record.test` "a wake holding a message already handed to the run is refused whole..."; the race (6 ports) is the store's compare-and-set: genuine DOOR |
| "a wake, with messages or without, that follows a last wake no longer the member's, as when another receiver woke the session meanwhile, is refused, recording nothing" | LOGIC | `wake-record.test` "a wake, with messages or without, that follows a last wake the record no longer holds..." - DOOR only for the `follows` comparison in each store |
| "receivers changing a member's wake record at once, before any wake of it, each change it, one after another" | DOOR (both) | Concurrent first write of the record (create race) |
| "a wake handing nothing over, as a renewal, is the last wake, and leaves what the run was handed" | LOGIC | `wake-record.test` "a wake that hands nothing over, as a renewal, is the last wake..." |
| "a new run of a session is handed nothing yet, so it is given again what it never read, and the member's other sessions keep what theirs were handed" | LOGIC | `wake-record.test` "a new run of a session is handed nothing yet, and the member's other sessions and last wake stay" |
| "a run's hand-over of a message goes once the board holds its read, so the record keeps only what is handed and unread" | LOGIC | `wake-record.test` "every change drops the messages whose read the board holds, from every run", "a read message handed to the run again is not refused..." |

## Integration files (test/*.integration.mjs)

### local.integration.mjs (local board; runs the 12 board contract suites on `newLocalBoard`, then its own cases; re-run from dist)

Its own cases are local-only. Dist re-run: the forwarder/command output shape cases are the only ones whose claim is
about the command file itself; the rest are rules.

| Case | Class | Target / reason |
| --- | --- | --- |
| "the forwarder prints the board folder it forwards for first, then one line per pass" | DOOR (local forwarder command) | `board forward` stdout shape. `forwarder-run.test` "a run says where it forwards, then each pass that did something, then that it stopped..." covers the lines in-process; keep one CLI case |
| "a post on a board with no forwarder running is delivered, by the forwarder the post starts" | FLOW | The local post sunshine path with the forwarder started on demand: post -> starter -> `board forward --idle` -> delivered, one forwarder process. Starting is `forwarder-starter.test` "a board folder that is not there yet is made and a forwarder is started on it, in that folder, with the idle lease the board gives and the environment it was given" (stand-in entry); a local command starting one is `board-command.test` "a local board's command starts a forwarder from the board entry beside the running command, and a NATS board's command starts none". Overlaps `local-started-forwarder` "many commands begun at once leave one live lease and one forwarder process running, the one that holds it" (eight such posts): keep one as the local form of flow 1 |
| "each command reading or writing the record prints one JSON value and nothing on standard error" | DOOR (board command) | stdout/stderr contract across subcommands; `single-command.test` "a command of one form answers with its value and exits 0" covers the generic door. Good dist smoke |
| "a post with no forwarder running answers queued with its id, exit 0, leaving its request in the outbox, and is delivered once a forwarder runs" | DUPLICATE | `forwarders.mjs` "a post with no forwarder running answers queued with its id, exit 0, and is delivered once a forwarder runs" (same board); adds only "one file in the outbox" (local layout) |
| "a post waits for a forwarder that is held, and is delivered once it is let go" | DUPLICATE | A13 "a post made while the board holds its delivery back returns its id and thread once delivered" and `forwarders.mjs` "a post made while the forwarder is stopped..."; logic in `submission.test` "a post waits however long a live forwarder takes..." |
| "an acknowledged message is not handed over again, before the forwarder records the acknowledgement, after it, or by a restarted forwarder" | LOGIC + DOOR (local) | `local-adapter-record.test` "a taken message's acknowledgement is a request in its recipient's outbox, and the message is not taken again while it waits"; `adapter.test` "listening once acknowledges the message it takes..."; `record-store.test` "a member's unacknowledged posts are those to it... until a decision records their acknowledgement". The restart part: DOOR (state on disk survives a forwarder restart) |
| "folders are made with the modes that let the file system refuse one member writing as another (modes asserted; one OS user cannot exercise the refusal)" | DOOR (local file layout) | `board-folder.test` "the folder holding members, and each member id segment in it, is shared and sticky", "a member's outbox and state are writable by their owner alone" cover the mode values; this is the real-mkdir check. Keep one |
| "a watching forwarder prints a line only for a pass that did something" | LOGIC | `forwarder-run.test` "a run says where it forwards, then each pass that did something..." |
| "the forwarder takes the sender from the outbox's location: a request claiming another sender is refused and nothing is recorded" | LOGIC | `local-requests.test` "a request names no sender, so one claiming a sender is refused as bad-record"; `forwarder.test` "a request whose file could not be taken is refused as bad-record..." |
| "the board gives its records only to a member that posts nothing, and refuses one that may post as not-granted" | LOGIC | `local-adapter-record.test` "a reader that posts to no one is given the records after a position..."; rule in `local/history.mjs` `grantedToPost` + `grants.test` "a member granted to address anyone may post...". In-process port, no CLI |
| "a recorder given no view keeps it as board.sqlite beside the board's folder, not inside it" | DOOR (recorder command, local) | Default view path; `recorder.test` covers the pass but not the default path. Missing small core: "default view path from config" (likely in `src/recorder/command.mjs`) |
| "the forwarder refuses a request over the size limit before recording it" | LOGIC | `local-requests.test` "a post request whose text is over the limit is refused as too-large on both sides"; `text-limit.test` |

### local-receiver.integration.mjs (A4, A5, A6, A14, A15, A17 on local; re-run from dist)

| Case | Class | Target / reason |
| --- | --- | --- |
| "the doors a harness runs answer a bad invocation with exit 1, never the 2 a harness reads as its own signal, and give the reason on standard error" | DOOR (`board-receive`, `board-read`) | Exit-code translation; `single-command.test` "a door a harness runs answers a refusal and a bad invocation alike with exit 1, its reason on standard error as well" and `harness-rows.test` "a row is found by its harness name, and a name with no row is refused..." cover it in-process; this proves the real bin wiring. Board-independent (needs no board at all) |

### nats-receiver.integration.mjs

Only runs the six receiver contract suites on `newNatsBoard` (see the contract tables). Every case starts a nats-server.

### nats.integration.mjs (NATS board; 12 board contract suites + own cases; re-run from dist)

(see below, after reading)

### forwarder-acknowledgements.integration.mjs (local only; mostly in-process)

| Case | Class | Target / reason |
| --- | --- | --- |
| "made while another connection holds the record ${how}, is recorded once the record is let go, by the same forwarder" (x2: for writing / for reading and writing) | DOOR (local record store) | SQLite lock behaviour with a real file. `record-store.test` "a decision waits on its clock for a record another connection holds however long, and is recorded once it is let go" covers BEGIN IMMEDIATE; the EXCLUSIVE variant has no unit. Belongs in `record-store.test` (unit with a temp file), not a subprocess suite |
| "made while another grants table, one the board refuses, sits beside its member's own, is recorded" | LOGIC | `grants.test` "${name} is refused whole, grants nothing, and is reported by its name, while every other table stays in force"; `forwarder.test` "the recipient's acknowledgement is decided as the post's acknowledgement..." |
| "made by a member whose named user the machine does not have, waits unrefused in its outbox, and that member is handed nothing, its take refused bad-grants" | LOGIC | `forwarder.test` "an acknowledgement is never refused, since no one waits to hear of it..." and "a user the forwarder could not find is refused as bad-grants"; `folder-owner.test` "a user the machine has no account for owns no folder, and is refused as bad-grants" |
| "made by a member whose named user the machine does not have, is recorded once the grants name no user for it, with nothing else changed" | LOGIC | Same as above + the forwarder re-reading grants (DUPLICATE of grants-faults' live re-read) |
| "a misconfigured member's waiting acknowledgements are left unread, while another member's posts are delivered" | LOGIC + DOOR | `forwarder.test` "a pass decides every request in an outbox that is its member's, and from one that is not only those whose writer waits to hear the refusal"; unreadable (chmod 000) file: `members-file.test` cases. One local DOOR case at most |
| "an idle forwarder's pass reads no post's text, neither of the backlog waiting for acknowledgement nor of an acknowledgement already recorded, and records each new acknowledgement" | DOOR (local record store) | In-process `runForwarder` over a real SQLite file; `record-store.test` "a post's sender, recipient and acknowledgement read back without its text". Already unit-shaped: move to `*.test.mjs` |

### local-backlog.integration.mjs (local only; in-process `runForwarder` with a counting record)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a full outbox of ${what}" (x5: acknowledgements that would only wait / ... whose files are not requests / posts whose files are not requests / posts decided earlier and not yet tidied away / posts queued for delivery) | LOGIC | Bounded work per pass. `outbox.test` "an outbox past the members' bound is read whole, as far as the forwarder's bound..." covers the read bound; the bound on lookups/decisions per request is a property of the pass plan in `src/local/forwarding.mjs` + `decisions.mjs`. **Missing core: a pure pass plan (requests in, lookups/decisions out)** whose unit test states the bound; today it is measured by counting calls on a real record with 1000s of files |
| "an outbox of ${OVERFULL} entries costs a pass no lookup and no decision, and its member's own commands are refused outbox-full" | LOGIC + DOOR | `outbox.test` "an outbox past the forwarder's bound is read no further than one entry past it" and "a request is written into an outbox holding fewer entries than the bound, and refused outbox-full"; the CLI refusal half is one DOOR case. Writes 20,000 files |

### local-members-input.integration.mjs (local only)

| Case | Class | Target / reason |
| --- | --- | --- |
| "the forwarder looks only in the folders of members the grants define" | LOGIC | `grants.test` "the members whose requests a forwarder decides are those the grants define and those a refused table names..." |
| "a request in a symbolic link is passed over and its target is not read" | DOOR (local file adapter) | `members-file.test` "a symbolic link is not followed, even to a file of the same owner" covers the reader; this proves the forwarder uses it. DUPLICATE in effect; keep only if the wiring is not otherwise asserted |
| "a request hard-linked to a file another user owns is refused as bad-record, without quoting it" | DOOR (local) | `members-file.test` "a hard link to a file another user owns is not taken"; wording: `local-requests.test` "an outbox request's refusal names what is wrong with ${what}, and quotes nothing the file holds". Hard-codes `/private/etc/shells` (macOS) and skips elsewhere |
| "a refusal names what was wrong with a request and never what its file held" | LOGIC | `local-requests.test` "an outbox request's refusal names what is wrong with ${what}, and quotes nothing the file holds" |

### local-identity.integration.mjs (local only)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a post request placed again after its post was recorded changes nothing a reader sees, whichever forwarder finds it" | LOGIC | `forwarder.test` "a request for a post the board already holds, from its sender, with ${what}, is refused as id-reused, not settled" |
| "a read request for a message already read settles from the record, as the read already logged, while the forwarder is held" | LOGIC | `submission.test` "a read the board already holds is recorded, writing nothing"; `forwarder.test` "any attempt at a read is settled once the record holds the message's read..." |
| "a member's next command, ${command} among them, removes its settled and refused requests from its outbox" (x2: heartbeat, posts) | DOOR (local adapter) | Outbox tidying on any command; **no unit test**. Decision of what is settled is `decisions.mjs` `isDecided`/`isSettled` (covered); the tidy is a local-adapter side effect. Needs one local DOOR case, or a unit over a temp folder |
| "a read of a message already read settles from the board with no forwarder running" | DUPLICATE | Same claim as the case two above (forwarder held vs stopped); `submission.test` covers both |
| "a read and a post are decided as before while another grants table, one the board refuses, sits beside their own" | DUPLICATE | `grants-faults.mjs` case 1 and `forwarder-acknowledgements` "made while another grants table, one the board refuses..." |
| "a refusal answers only the attempt it was written for, so a later attempt at the same read is decided afresh" | LOGIC | `forwarder.test` "the refusal of one attempt at a read leaves a later attempt to be decided" |
| "a second forwarder on the same board is refused as forwarder-running while the first is live" | LOGIC + DOOR | `forwarder-record.test` "a forwarder starts only while no other's record is live..."; exit 1 + JSON from `board forward`: one DOOR case |
| "a forwarder record past its expiry counts as no forwarder, and a forwarder starting then removes it" | LOGIC | `forwarder-record.test` "a forwarder starts only while no other's record is live, and removes the expired ones it finds"; `local-formats.test` "a forwarder's record is live until its expiry..." |
| "a forwarder stopped with SIGTERM says so, removes its record, and a post is then answered queued at once" | DOOR (forwarder process) | SIGTERM -> abort wiring of `board forward`. `forwarder-run.test` "a pass waiting on the store ends with the abort of the stop signal, and the run stops cleanly, letting its record go" covers the core. Keep one case (signal handling is a process door) |
| "each folder's owner clears stale temporaries from crashed writes when it starts, and leaves a recent one" | LOGIC + DOOR | `local-formats.test` "a temporary file older than the stale age is stale..."; `board-folder.test` "a file in a member's folders is removed, and its stale temporaries cleared, only through the own folders..." |
| "a post from an outbox its user owns is delivered" | DUPLICATE | A14 "a sender whose entry names the operating-system user it runs as is framed as verified by ${withUser}..." on local posts with the same grant; `forwarder.test` "a member whose entry names a user is heard only from an outbox that user owns..." |
| "a post from an outbox another user owns is refused as not-granted, saying why" | LOGIC | `board-folder.test` "a member's own folders are refused, nothing of the member's made, where the entry names another user, or one this machine does not have"; `folder-owner.test` |
| "an acknowledgement in an outbox, and a heartbeat in a state folder, the member's user does not own are not heard, and the acknowledgement waits in its outbox unrefused" | LOGIC + DOOR | `forwarder.test` "a member's acknowledgement is decided only from an outbox its named user owns". Heartbeat ownership has **no unit test** (presence read through `members-file`): one local DOOR case |
| "a receiver armed in a state folder the member's user does not own is refused as not-granted, not taken for one a newer receiver displaced" | LOGIC | `board-folder.test` "a member's own folders are refused..."; `receiver.test` "a receiver whose arming the board no longer holds ends as not armed, not as displaced by a newer one" |
| "${command} as another member, run by a user that member's entry does not name, is refused before any folder of that member is made, and the member then ${command}s" (x3: post, heartbeat, receive) | LOGIC | `board-folder.test` "a member's own folders are refused, nothing of the member's made, where the entry names another user..."; all commands go through `ownFoldersOf` (`board-folder.test` "a member's folders are touched only through the own folders ownFoldersOf gives..."). One DOOR case suffices, not one per command |
| "${command} as another member, run by a user that member's entry does not name, is refused before it touches the member's folders, leaving its decided requests and stale temporaries" (x5: post, heartbeat, listen, read, posts) | LOGIC | As above; the per-command fan-out re-proves one guard through five CLIs |
| "a user this machine does not have is refused as bad-grants" | LOGIC | `folder-owner.test` "a user the machine has no account for owns no folder, and is refused as bad-grants" |

### local-outbox.integration.mjs (local only)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a full outbox queued while the forwarder runs is recorded in the order it was queued, a reply in its parent's thread" | LOGIC | Order: `outbox.test` "an outbox is read as its requests' names, in order, and nothing else in it"; thread: `forwarder.test` "a reply carries its parent's thread, through a chain of replies". Places `MAX_OUTBOX_ENTRIES` files and waits for a live forwarder |
| "one pass of `board forward` decides every request of a full outbox" | LOGIC (+ DOOR for `board forward` single pass) | Pass plan; **missing core: pure pass plan** (as in local-backlog). The single-pass CLI is already shown by local.integration "the forwarder prints the board folder it forwards for first, then one line per pass" |
| "an outbox ${over} past the members' bound, as a count that came out low can leave it, is drained oldest first, and its member's commands are accepted again without clearing it by hand" (x2: 1 and MAX over) | LOGIC | `outbox.test` "an outbox past the members' bound is read whole, as far as the forwarder's bound, and one holding more is overfull..." |
| "a member's command is refused outbox-full, writing nothing, while its outbox holds the most it may, and writes once there is room" | LOGIC | `outbox.test` "a request is written into an outbox holding fewer entries than the bound, and refused outbox-full, leaving nothing, once it holds that many". DUPLICATE of local-backlog's outbox-full CLI check |
| "posts made at once by a member whose outbox is nearly full are each queued or refused outbox-full, and every post queued is delivered once the forwarder goes on" | LOGIC | `outbox.test` "requests written at once never make an outbox hold more than the bound, even when each counts the outbox before any of them is placed" |
| "a pass over several members' requests commits their decisions together" | LOGIC | In-process; `record-store.test` "a pass's decisions are recorded together: where one of them fails, none of them is". The "one decideAll per pass" is the pass plan (missing core). Already unit-shaped |

### local-record.integration.mjs (local only)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a decision a killed forwarder left in the record makes every command refuse no-board, until a forwarder started then rolls it back and the commands answer" | FLOW (handling) / DOOR (local store) | Forwarder crash mid-commit and recovery: real SQLite hot journal. Cores: `local-adapter-record.test` "a query over a record left mid-commit with no forwarder at all, and none to be started, refuses at once" and "a query over a record left mid-commit with no forwarder live has one started by the board, and answers once that forwarder is live", `record-store.test` "a writer that meets the hot journal a killed writer left rolls it back and decides, without waiting". Keep one (crash recovery is important enough) |
| "two writers making a fresh record at once both decide, and each decision is kept (trial ${trial})" (x5) | DOOR (local store) | Create race of the SQLite file between processes. Belongs in `record-store.test` (spawning two node processes on a temp file is still a store-level test). Five trials is a repetition to catch a race, not five claims |
| "a forwarder resumed after another took over ends, leaving the successor's record, and the successor hands a post over; killed, its record lapses and a forwarder started then does too" | FLOW (handling) | Local forwarder failover across processes (SIGSTOP, lapse, successor, SIGKILL, lapse, successor). The rules: a renewal finding another's live record ends the run, `forwarder-run.test` "a renewal that finds another forwarder's record live ends the run with that refusal, its own record let go, and no pass after" and `forwarder-record.test` "a renewal that finds another forwarder's record live is refused, writes nothing, and leaves that record live"; a lapsed record gives way, `forwarder-record.test` "a forwarder starts only while no other's record is live, and removes the expired ones it finds". Its killed half is DUPLICATE of `forwarders.mjs` "a forwarder killed while posts wait for it, and another started, hands every one of them over"; keep this one as the local failover flow, since it alone asserts the resumed forwarder ends. Costs two real short-lease lapses |
| "a forwarder resumed after another took over ends, and the successor hands each post over once, the board showing each delivered" | DUPLICATE | `forwarders.mjs` "two forwarders running at once hand each post over once, and the board shows each delivered" (same pause, lapse, start, resume setup), and the previous case for the resumed forwarder ending |
| "a forwarder that finds the record held by another connection keeps running and keeps its lease, so a post waits for it and is not answered queued, and everything is delivered once the record is let go" | LOGIC | `src/local/forwarding.mjs` (a held record counts as progress): `local-forwarding.test` "a pass whose reads of the record are met by a record another connection holds keeps the forwarder's record renewed: waiting on a reader is not a hang"; `local-forwarder-lease.test` "a forwarder waiting to open the record another connection holds keeps its record renewed" and "a forwarder whose decision waits for the record another connection holds keeps its record renewed, and then decides"; the post's wait: `submission.test` "a post waits however long a live forwarder takes, an hour past the old five seconds included, and answers delivered once the board holds it". Those unit cases sit in impure files (real folders and SQLite). Builds a second board and waits three real renewals |

### local-started-forwarder.integration.mjs (local only; a forwarder a command starts)

Each case builds a local board with forwarders allowed and has the board's own commands start the forwarder, then
finds it by its working folder (`started-forwarders.mjs`). The starter's decisions (`src/local/forwarder-starter.mjs`)
are mixed with its effects: its unit file runs a stand-in `board` entry as a real process. **Missing core: the
starter's decisions** (start or not, from the live leases, the board folder's owner and the last failed start; give up
after one lease; whose output becomes `forwarder.log`), as a pure function of what it observed.

| Case | Class | Target / reason |
| --- | --- | --- |
| "many commands begun at once leave one live lease and one forwarder process running, the one that holds it" | DOOR (local forwarder lease, across processes) | Eight `board post` processes each start a forwarder; the claim lock in the real folder leaves one. In one process: `forwarder-record.test` "eight claims made at once in one process leave one holder, the others refused"; `forwarder-starter.test` "askings that overlap share one attempt, so a command that asks twice at once starts one forwarder". The cross-process claim is the adapter's: keep one |
| "the started forwarder's output file says what it forwards, and what the grants it decides by leave out" | DOOR (the started forwarder's output file) | Lines: `forwarder-run.test` "a run with an idle length says where it forwards, what the grants leave out and that it stopped, and no line for a pass"; keeping the winner's output: `forwarder-starter.test` "the output of a forwarder that takes the lease is kept as the board's output file" (stand-in entry). What only this shows is the real `board forward` writing `forwarder.log`; could merge with `local.integration` "the forwarder prints the board folder it forwards for first, then one line per pass" |
| "a forwarder that ends idle is started again by the next command, which is delivered and not queued" | FLOW (handling) | The local form of forwarder down and up: idle end, then started on demand. Idle rule: `forwarder-run.test` "a run with an idle length ends once its passes have taken no request for that long, letting its record go and looking once more"; `local-forwarder-lease.test` "a forwarder run with an idle length ends once it has taken no request for that long, its record let go". Waits a real 3 s idle lease |
| "a forwarder started by the receiver of the agy plugin, run as a hook, outlives the hook and its process group" | DOOR (forwarder launch, process) | Detached session (`launchDetached` in `src/local/forwarder-launch.mjs`) surviving a SIGKILL of the hook's process group; the plugin folder's `board` entry: `build.test` "the build writes the agy plugin folder: its three source files as they are, and the one-file builds of its hook, its receiver and the `board` entry a forwarder is started from". No unit can show a process outliving its group: keep |
| "is delivered by a forwarder its own wait starts once the stopped one lapses, and is not answered queued" (describe "a post whose forwarder stops making progress after its request is written") | FLOW (handling) | Local failover during a post's wait: the post's liveness check is the starter's `ensure`, which starts a successor once the stopped one's lease lapses. `submission.test` "a waiting post asks whether a forwarder is live once a quarter of the lease..."; `forwarder-starter.test` "a forwarder whose lease is live is left alone, and nothing is started until the lease lapses". Overlaps the `local-record` failover case; keep one of the two. Waits a real 2 s lease |
| "is delivered, by that forwarder or one started again, and is not answered queued" (describe "a post whose request is written as its forwarder ends idle") | LOGIC + DOOR | Last-look rule: `forwarder-run.test` "a run that finds a request in its last look takes its record again and carries on" and "a run that finds a request in its last look and is refused its record, as another forwarder holds it, ends"; `local-forwarder-lease.test` "a forwarder ending idle that finds a request in its last look takes its record again and decides it". The race between a real ending forwarder and a command's write is the local adapter's door, held open by `held-at-release.mjs`: keep one |
| "a post answers queued with no-forwarder where the forwarders folder cannot be written, leaves no forwarder process running, and its output says why" | LOGIC + DOOR | `submission.test` "the next step is delivered once the board holds the post, refused once the forwarder refused it, and checked for a live forwarder only after those"; a failed start's reason: `forwarder-starter.test` "a forwarder that fails before it says anything leaves why, from its standard error, in the board's output file". The real forwarder refused the lease (`board-failed`) and ending is a local DOOR; it is also what `newLocalBoard` relies on to keep forwarders out |
| "a command that only reads starts the forwarder where it may, and a post queued before is then delivered" | FLOW (handling) | Forwarder down then up, the forwarder started by a read-only command. A local command starting one: `board-command.test` "a local board's command starts a forwarder from the board entry beside the running command, and a NATS board's command starts none" (through `present`). DUPLICATE in effect of `forwarders.mjs` "a post with no forwarder running answers queued with its id, exit 0, and is delivered once a forwarder runs" on local, except who starts the forwarder; keep one |
| "a board command run through a link to the entry starts the forwarder from the entry the link names" | DOOR (forwarder launch, file system) | `boardEntryBeside` in `src/local/forwarder-launch.mjs` (follows the link). `forwarder-starter.test` "a command run through a link to the entry starts the entry beside the one the link names" makes the same claim over a real link with the stand-in entry; one of the two suffices |
| "a command whose configuration is named by a path relative to the folder it runs in starts a forwarder that forwards the same board" | LOGIC + DOOR | `src/config.mjs` `configFoundFromAnyFolder` (resolves a relative `BOARD_CONFIG` against the command's folder before the forwarder runs in the board folder): pure, **no unit test**. The wiring in `src/process-io.mjs` is the command door: one case |
| "the first command on a board folder that does not exist yet makes it and starts the forwarder there" | DOOR (board command) | `forwarder-starter.test` "a board folder that is not there yet is made and a forwarder is started on it, in that folder, with the idle lease the board gives and the environment it was given" covers it with the stand-in entry; this is the real command's. Could merge with `local.integration` "a post on a board with no forwarder running is delivered, by the forwarder the post starts" |

### local-unread.integration.mjs (local; runs `wake-records.mjs` contract with an in-process port, plus its own)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a wake record the board did not write, or a file in its place that is no database, is refused as bad-record" | LOGIC + DOOR | `wake-record.test` "a wake record the board did not write is refused as bad-record" (text); the not-a-database half is local store: `recorder-view.test` analogue exists for views, none for wakes. Local store unit, not integration |
| "commits leave nothing in the member's state folder beside its wake record and SQLite's own log" | DOOR (local file layout) | Store-level; unit-shaped (in-process port) |
| "a read the member has asked for while no forwarder runs is answered queued, leaves the message unread until it is recorded, and is recorded once one runs" | FLOW (handling) | Read with forwarder down then up. `submission.test` "a read with no live forwarder writes its request and answers queued at once". Overlaps A13 "a read by anyone but its recipient ... while the board can record nothing" (whose last assertion is the same queued read) - one of the two |
| "a read waits for a forwarder that is held while its record is live, and is recorded once it is let go" | LOGIC | `submission.test` "a read waits however long a live forwarder takes, ten minutes included, and is recorded once the board holds it". Builds a second board |
| "acknowledging a post through listen does not settle it as read" | LOGIC | Port contract; `adapter.test` "listening once acknowledges the message it takes..."; distinction ack vs read is `records.test`/`forwarder.test` "the recipient's acknowledgement is decided as the post's acknowledgement...". Should be in `wake-records.mjs` (both boards) |
| "a wait with nothing unread ends with none at its timeout, and a post made during it ends it" | DOOR (both, but local only today) | Port contract of `nextUnread` wake-up on a new post (local: file watch/poll; NATS: consumer). Belongs in `wake-records.mjs` so NATS proves it too |

### local-unreadable.integration.mjs (local only)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a post request ${how} is refused to its member as bad-record, and the forwarder goes on for every member" (x2: locked by its member / that parses but is larger than any request) | LOGIC + DOOR | `members-file.test` "a file larger than any request is not taken"; `forwarder.test` "a request whose file could not be taken is refused as bad-record, saying why, or deferred where no one waits on it". chmod 000: one local DOOR case |
| "an acknowledgement request waits unrefused in its outbox, and the forwarder goes on for every member" | LOGIC | `forwarder.test` "a request whose file could not be taken is refused as bad-record, saying why, or deferred where no one waits on it" and "an acknowledgement is never refused...". DUPLICATE of forwarder-acknowledgements "a misconfigured member's waiting acknowledgements are left unread..." (same chmod 000 setup) |
| "a member whose heartbeat cannot be read is answered as not present, to any member asking" | DOOR (local) | No unit: presence read through an unreadable file. Small local DOOR, unit-able over a temp folder |
| "a member's ${what} that cannot be listed is passed over, and the forwarder goes on for every other member" (x2: outbox, folder) | DOOR (local) | `outbox.test` covers listing but not an unlistable folder; pass continuing past a member's error is the pass plan (missing core). Unit-able over a temp folder |

### local-waiting-receivers.integration.mjs (local only)

| Case | Class | Target / reason |
| --- | --- | --- |
| "receivers waiting on a member with thousands of handed, unread messages do not hold the forwarder off other members' posts" | DOOR (local store, load) | A performance/contention property of the local SQLite reads (`nextUnread` query vs forwarder write lock): records 30,000 posts, starts 3 waiter processes, 10 probe posts. Not a rule; a store property. Keep as a local store check (it is the only guard on that query's cost), but it is the heaviest single local case |

### local-wake.integration.mjs (local only)

`wakeOncePerMessage(['no forwarder running', 'the outbox too full to queue a read'])` = 6 cases, `wakeOncePerRun('no forwarder running')` = 1 case, plus one describe.

| Case | Class | Target / reason |
| --- | --- | --- |
| "${count} unread, with no forwarder running" (x3: 1, 2, 3) | LOGIC | The claim (each message reaches the session in exactly one wake even when its read cannot be recorded) is the wake-record rule: `receiver.test` "a receiver never hands its session a message already handed to it, read or not, and hands the next"; `wake-record.test`. Through stand-in Claude + real heartbeat-interval wait. One FLOW case ("a read that cannot be recorded never re-wakes the session") is worth keeping; counts 1/2/3 add nothing the unit does not |
| "${count} unread, with the outbox too full to queue a read" (x3) | LOGIC | Same rule; condition differs only in why the read is not recorded (`outbox-full` vs `no-forwarder`), which `read-door.test` "a read the board holds for later is reported queued..." and `receive-door.test` "a receiver whose read step fails with an error that is not a refusal still arms, hands over only what its session was not handed..." cover |
| "2 unread, with no forwarder running" (wakeOncePerRun) | LOGIC | `receiver.test` "a receiver that starts a new run of its session is handed again what its earlier run was handed and never read, once"; `receive-door.test` "a claude receiver armed by a SessionStart that takes the session up in a new process is handed again what the session never read..." |
| "hands nothing over and fails as a hook does, leaving the message for a receiver that can commit it" | LOGIC + DOOR | `receiver.test` "a receiver whose wake cannot be committed hands nothing over, and leaves nothing handed to its session nor any wake recorded"; exit 1 `board-failed` from the process: `single-command.test`. Local DOOR (folder in the wake file's place) |

### local-wake-rewrite.integration.mjs (local only)

`wakeOncePerMessage([crlf, tags, closing])` = 9 cases.

| Case | Class | Target / reason |
| --- | --- | --- |
| "${count} unread, with a harness that writes line ends as \\r\\n" (x3) | LOGIC | `frame.test` "a frame whose closing line is missing is no frame, and one whose text a harness rewrote still counts as its own message"; `transcript.test` "the window keeps the \\r\\n line ends agy shows the model, so a frame in it is still found" |
| "${count} unread, with a harness that drops tags from the text" (x3) | LOGIC | Same `frame.test` case |
| "${count} unread, with a harness that rewrites every frame past reading" (x3) | LOGIC | `frame.test` "a frame a harness broke is never counted as another message's, and hides no frame after it"; plus the wake-record rule that an unread message is not re-handed. Nine full stand-in sessions with a real heartbeat-interval wait each for claims `frame.test` + `receiver.test` make value-in/value-out |

### nats.integration.mjs (NATS board; 12 board contract suites on `newNatsBoard`, then its own cases; re-run from dist)

Every case below starts its own nats-server, provisions JetStream, issues credentials for 5 members and starts a forwarder.

| Case | Class | Target / reason |
| --- | --- | --- |
| "a message taken and not acknowledged holds back the later ones, and is the one taken next" | DOOR (NATS port) | Consumer ack semantics in a real server. Local counterpart is `local-adapter-record.test` "a taken message's acknowledgement is a request in its recipient's outbox, and the message is not taken again while it waits". Candidate for a shared port contract (both boards) |
| "a post is unread for its recipient's sessions at once, with no member writing the view" | DOOR (NATS port) | Covered on both boards by `wake-records.mjs` "the next unread is the oldest post to the member that is not read..."; the "no member writing the view" half is NATS-specific. Near-DUPLICATE |
| "the board gives its records only to a member that posts nothing, and refuses one that may post as not-granted" | DOOR (NATS) | Same title as the local.integration case: should be one port-contract case on both boards. Rule: `grants.test` "a member granted to address anyone may post..."; NATS listing: `nats-permissions.test` "a reader that may post lists the posts of each member it may read, and no facts..." |
| "a port once closed refuses every later operation as no-board, and connects no more" | LOGIC | `nats-reconnecting.test` "once closed, work makes no connection again and resolves to what was lost, and opening is refused no-board" |
| "a listen waiting on the board settles as no-board, exit 1, once its server goes" | FLOW (handling) / DOOR | Server disappears under a waiting command: CLI exit translation. Keep one of this and the next two |
| "a receiver waiting on the board settles as no-board, exit 1, once its server goes" | DUPLICATE | Same server-goes translation as the listen case, through `board-receive` |
| "a wait for a member's next unread message settles as no-board once its server goes" | DUPLICATE | The port under both cases above; keep this one at port level if the CLI cases go |
| "a receiver waiting with nothing to hand over makes no consumer on the server while it waits" | DOOR (NATS server resources) | Only a real server shows consumers created. Keep |
| "more of a member's waits at once than it has views each settle by their timeout" | DOOR (NATS) | View pool exhaustion; `nats-requests.test` "a listing whose views are all held waits for one, however long, and lists once one is free" covers the waiting logic with a stub |
| "a member's waits that ended leave every view free, so its next wait finds what is unread" | DOOR (NATS) | View release in a real server |
| "each look past a backlog already handed to the run costs a listing rather than a request per message" | DOOR (NATS, cost) | Request count through `latencyProxy`; 1000 publishes. Cost property of `src/nats/unread.mjs`; could be a unit over `stub-connection` counting calls |
| "a look past a backlog of messages read and not yet settled overruns its timeout by an entry's work, not by the backlog's" | DOOR (NATS, cost) | Same shape (request count with 50 ms latency); unit-able against a stub counting requests |
| "looks with no time to wait each remove what they pass of a backlog of messages read and not yet settled, so one reaches the message behind it" | LOGIC + DOOR | Unread-bucket cleanup rule in `src/nats/unread.mjs`; **no unit test** names it. Missing core: "which unread entries a look settles" |
| "a connection's first look, with no time to wait, finds the newest of a backlog of unread messages when the run was handed the rest" | DOOR (NATS) | `nats-catch-up.test` "a view whose messages pending at its creation lapsed before delivery is caught up..." covers the catch-up logic; 500 serial publishes |
| "a forwarder whose server answers slower than a request may wait goes on forwarding once the server answers again" | FLOW (handling) | Server paused then resumed. Core: `nats-requests.test` "work a server leaves unanswered in time while its connection is open is asked again until it is answered" |
| "a board named by tls:// is not reached over a connection the server does not encrypt, and says so as no-board" | DOOR (NATS transport) | `config.test` "a nats server is reached encrypted, or unencrypted only on this machine" covers config; only a server shows the TLS refusal. Keep |
| "a request whose outcome the board refuses to store for its limits ends the forwarder with that refusal, stays in its slot, and is recorded once the board takes outcomes again" | FLOW (handling) | Stream limit hit: forwarder exits `board-failed`, request survives, recovery after restart. Real-server only |
| "a forwarder whose server is restarted under it goes on forwarding once the server is back" | FLOW (handling) | Server restart; the canonical NATS resilience E2E. Keep |
| "a watching recorder goes on recording once its server is back" | FLOW (handling) | Recorder across server restart; core `recorder.test` "a watching recorder says each pass that recorded something, goes on past a board it cannot reach..." |
| "a post whose connection closes once its request is written reaches the board again, answers with its id, queued where its forwarder is paused, and is delivered once" | DOOR (NATS) | `submission.test` "a post whose wait for its outcome fails once its request is written, and which reaches the board again, is delivered as it is decided" covers the logic. Overlaps `nats-submission.integration` (cutting proxy) |
| "a request found again after the board holds its outcome, as a forwarder stopped before removing it leaves it, is not recorded again" | LOGIC | `forwarder.test` "a request whose outcome the record already holds, a fact or this attempt's refusal, is settled and records nothing" |

### nats-doors.integration.mjs (NATS only; each test starts its own server via `installation`)

The installation doors (`issue`, `keep`, `revoke`, `provision`) exist only on NATS; these are the real-server proofs.

| Case | Class | Target / reason |
| --- | --- | --- |
| "an issued credential, kept by `board keep`, lets the member's commands post as that member, and the keeper's socket goes when it stops" | FLOW | Operator sunshine: issue -> keep -> post. `nats-credential.test` "a member's credential is its member id's user, signed by the account's signing key, with its grants as permissions"; `nats-keeper.test` "a keeper's folder is its user's alone, and goes with its socket when the keeper is closed". Keep as the NATS onboarding E2E |
| "a keeper refuses input that is not an issued credential of the configured account, exit 1" | LOGIC | `nats-credential.test` "a credential is taken only whole, and only from the configured account". The refusal comes from parsing the credential (`credentialFrom`); whether `board keep` needs a reachable server to give it was not verified. If not, it needs no server |
| "revoking a member refuses every credential issued to it until then, and one issued after is honoured" | FLOW (handling) / DOOR | Revocation in a real server (account JWT update via system account). `nats-revocation.test` covers the JWT. Keep |
| "provision makes the streams and buckets on a bare installation, which issuing needs, and leaves them as they are when run again" | DOOR (NATS `provision`) | Idempotent provisioning; only a server shows it. Keep |
| "a member's listen waiting on the board settles as no-board, exit 1, once the member is revoked" | DOOR | Server closes a revoked user's connection; translation to `no-board`. Overlaps nats.integration "a listen waiting on the board settles as no-board, exit 1, once its server goes" (same translation, different cause) |

### nats-member-operations.integration.mjs (NATS only; one board for the file via `before`)

| Case | Class | Target / reason |
| --- | --- | --- |
| "every operation of the port is answered for the member it acts as, a take included once the redelivery lease is another than the listener was made under" | DOOR (NATS permissions x port) | The one case that proves every `PORT_OPERATIONS` request is admitted by `permissionsFor` in a real server. Exactly the target door test; cheap because the board is shared across the file. Keep |
| "a post under a credential that lacks a permission the post uses is refused not-granted, saying to issue the credential again" | DOOR (NATS) | Permission-violation -> `not-granted` translation; `nats-requests.test` "a post whose write the server refuses for the member's permissions, nothing having been written, is refused not-granted with no wait, saying to issue the credential again" covers it with a stub. Keep one real-server case (this or nats-submission's third) |

### nats-server-permissions.integration.mjs (NATS only; one server for the file via `before`)

All DOOR (NATS server permissions): raw NATS clients with a member credential try what the board never would and the
server must refuse. Values are pinned by `nats-permissions.test`; only a server enforces them. Cheap (one server for the file).
Keep the whole file as the security door suite.

| Case | Class | Target / reason |
| --- | --- | --- |
| "A1: a member's credential writes no request in another member's slots, and no record of the board" | DOOR (NATS) | Server enforcement of `nats-permissions.test` "a member writes nothing of the board's: only requests to its own slots, each named, and its own keys". Supersedes contract A1 case 1 as the impersonation proof |
| "A2: a member's credential reads no record of a message it is neither party to nor granted, by a get or a listing" | DOOR (NATS) | Enforcement of "a member reads only the records of messages to it, from it, and from whom it is granted..." |
| "a member's credential makes no consumer under another member's listener or view name, on any filter it may read" | DOOR (NATS) | Enforcement of "every consumer a member's permissions let it make... is named for that member alone" |
| "a member's credential gets nothing by subject from another member's refusals, unread entries or wake record" | DOOR (NATS) | Enforcement |
| "a member's credential writes a request only to its own named slots, so the server bounds how many it has waiting" | DOOR (NATS) | Enforcement |
| "a member's credential writes no other member's presence or armed receiver, and reads no bucket message by sequence" | DOOR (NATS) | Enforcement |
| "a member's credential writes and removes nothing under another member's unread entries or wake record" | DOOR (NATS) | Enforcement |
| "a member's credential answers every get about an id it may not read exactly as about an id the board does not hold" | DOOR (NATS) | Enforcement; the NATS half of show/facts/read "answered exactly as an id the board does not hold" |
| "a member's credential reads the last request in each of its own slots, and none in another member's" | DOOR (NATS) | Enforcement |

### nats-submission.integration.mjs (NATS only; each test builds a whole NATS board)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a post whose connection closes after its request reached the board, before the board said so, and which cannot reach the board again, is refused unconfirmed with its id, and is delivered once" | LOGIC + DOOR | `submission.test` "a post whose write fails as the board reports, the board staying out of reach for the whole of `reachWithin`, is refused unconfirmed with its id and the way to settle it"; `nats-requests.test` "a post whose connection the server closes for its credential while the write is under way, the write perhaps landed, is not answered as writing nothing...". The real-socket cut via `cuttingProxy` is the DOOR part; keep one |
| "a post whose connection closes after its request reached the board, before the board said so, and which reaches the board again, is answered as the board decides it, once" | LOGIC | `submission.test` "a post whose write failed, and whose board is reached again holding the post, is delivered without writing it again". DUPLICATE in effect of nats.integration "a post whose connection closes once its request is written reaches the board again..." |
| "a post whose request the server refuses to take answers not-granted with the board's own reason, and no id, since nothing was written" | DUPLICATE | nats-member-operations "a post under a credential that lacks a permission the post uses is refused not-granted, saying to issue the credential again" (same mint-a-narrower-credential setup) |

### nats-wakes.integration.mjs (NATS; runs `wake-records.mjs` contract via a NATS port, plus its own)

| Case | Class | Target / reason |
| --- | --- | --- |
| "a member may not commit another member's wake, nor read its wake record" | DOOR (NATS permissions) | Port-level proof of `nats-server-permissions` "a member's credential writes and removes nothing under another member's unread entries or wake record". Near-DUPLICATE; keep the raw-server one |
| "a look that finds a message to hand over has removed every read message it passed over" | LOGIC + DOOR | Same unread-bucket cleanup rule as nats.integration "looks with no time to wait each remove what they pass..."; DUPLICATE of it. Missing core in `src/nats/unread.mjs` |

## Contract suites: both boards, and the dist re-run

| Suite | Both boards necessary? | Dist re-run shows something only dist can? |
| --- | --- | --- |
| a1-sender | Case 1 only (NATS credential; superseded by nats-server-permissions "A1: ..."); rest board-independent LOGIC | No |
| a2-reads | Listing door yes (different history readers); refusal is LOGIC on local, permissions on NATS | No |
| a3-offline | Yes: post -> listen flow per adapter | Only as a smoke that `board post`/`listen`/`forward` run vendored |
| a7-presence | One store case per board; rule is `lease.mjs` | No |
| a9-ids | Longest-id case yes (path length vs subject tokens); malformed-id case no | No |
| too-large | 1 MiB delivered: NATS yes (payload limit), local covered by unit | No |
| show | NATS yes (permission-hidden -> unknown-message); local is LOGIC | No |
| a13-delivered | First case as flow; reply/read/facts rules are LOGIC; facts/show hiding is NATS DOOR | No |
| forwarders | Yes: queued-then-delivered and failover are adapter behaviour (SQLite lock vs JetStream batch) | Only as smoke for `board forward` |
| grants-faults | Yes for "running forwarder re-reads grants" (folder vs `--grants` + credentials); rules are LOGIC | No |
| a10-recorder | Rebuild-equal yes (two history readers); the rest LOGIC | Smoke for `board-recorder` |
| a11-thread | Watching recorder flow on one board; spans are LOGIC | No |
| a4/a5/a6/a14/a15/a17 (receiver) | No: claims are about `src/receiver/*`, `frame`, `harness-rows`, `agy/stop`, already unit-tested value-in/value-out. What differs by board is the port (unread, wake commit, armed receiver, presence), which `wake-records.mjs` already pins on both. Exceptions: A14 `verifiedBy` (credential vs grants-alone vs os-user) and A5 "armed at once" race | One sunshine wake per harness row (claude, pi, codex, agy plugin) shows the vendored `board-receive`, `board-read`, `board-agy-hook`; re-running every receiver case on both boards from dist proves nothing more |
| wake-records | Yes: the port contract per store, the target shape | Not re-run |

## Summary

### Flows the lean end-to-end suite needs

1. Post -> forwarder -> listen and facts, on each board (A3 + A13 "a post returns its id and thread...").
2. Forwarder down then up: a post answered queued, then delivered; a read answered queued, then recorded. Each board. On local, the forwarder is started by a command: a post on a board with none, and a forwarder ended idle started again (`local-started-forwarder`).
3. Forwarder failover: two forwarders live, and a killed forwarder replaced after its lease lapses. Each board (`forwarders.mjs`).
4. Local crash recovery: a forwarder killed mid-commit leaves `no-board` until the next forwarder rolls the record back.
5. NATS server pause, restart and stream limit: the forwarder and a watching recorder carry on. Waiting commands end `no-board`.
6. A running forwarder takes up a changed grants table on each board, with the other members unaffected.
7. Receiver wake per harness row on one board: claude (wake, then prompt marks read and re-arms), pi, codex and agy (plugin Stop loop). Add a receiver killed mid-hand-over and a session that dies.
8. Recorder: a watching recorder builds the view, and a deleted view is rebuilt equal. Each board.
9. NATS operator onboarding: provision, then issue, keep, post, then revoke.
10. Dist smoke: one run of each command and the agy plugin on each board. This would replace re-running four whole suites.

Door suites to keep, as they are: `nats-server-permissions`, `nats-member-operations` "every operation of the port...", and `wake-records.mjs`. Grow `wake-records.mjs` into the shared port contract by moving in take/ack ordering, a `nextUnread` woken by a post, records only for a non-poster, the armed-receiver race and presence withdrawal. These are scattered today across local-only and NATS-only files.

### Missing cores the LOGIC cases point to

- **Who may list whose posts, and the refusal.** Today `local/history.mjs` and `nats/history.mjs` each decide it.
- **Facts visible to a reader.** `local/adapter.mjs` holds this rule inline (`isShownTo(...) ? record.facts(id) : {}`). The read pre-check before queuing is the same kind of rule. `messageShownTo` has no unit test of its own.
- **A pure forwarder pass plan.** It would own the bounded lookups and decisions per pass, oldest first, one `decideAll`, and passing over an unlistable or misconfigured member. Today `local-backlog` and `local-outbox` measure this by counting calls on a real SQLite record with 20,000 files.
- **The NATS unread-bucket rule** (which entries a look settles) in `src/nats/unread.mjs`. Its cost properties (one listing, not a request per message) could be unit-tested against `stub-connection`.
- **Outbox tidying on a member's command** has no unit test.
- **The recorder's default view path** has no unit test.
- **The exact `why` of a `not-granted` refusal** is asserted only in the contract suites.
- **The local forwarder starter's decisions.** `src/local/forwarder-starter.mjs` decides whether to start (live lease, the board folder's owner, a failed start within a lease slice), when to give up (one forwarder lease) and whose output becomes `forwarder.log`, inside the loop that spawns and polls. Its unit file tests it by running a stand-in `board` entry as real processes.
- **A relative `BOARD_CONFIG` resolved for a forwarder started in the board folder** (`configFoundFromAnyFolder` in `src/config.mjs`) is pure and has no unit test; only `local-started-forwarder` proves it.

### Biggest structural costs

1. **A whole board per test.** `freshBoardForEachTest` and `sessionsForEachTest` build one for every contract case. On NATS that is a new `nats-server`, JetStream provisioning, a credential and in-process keeper for each member (redone on every `grant`), and a forwarder. Only `nats-member-operations` and `nats-server-permissions` share a server across their file.
2. **Two cold Node starts per command.** Every `board.run` goes through the supervisor, and `eventually(() => board.run([...]))` spawns on each 20 ms probe. A9's malformed-id case alone runs 72 commands on each board for a rule `member-id.test` already owns.
3. **Receiver suites run on both boards, then again from dist.** Their claims are receiver-core logic. Each stand-in hook is `sh` plus a `board-receive` process.
4. **Real-time waits:**
   - `wakeOncePerMessage`/`wakeOncePerRun` wait a full heartbeat interval in each of 16 cases. `frame.test` and `receiver.test` already decide those claims.
   - A15 has two 5 s interval cases.
   - `nextHandedOver` waits 3 s on an empty inbox.
   - Lease-lapse cases wait 1 s.
   - `listenToTheEnd` waits 1.5 s on its last listen.
5. **The dist re-run doubles the four heaviest files**, both NATS runners among them.
6. **Bulk fixtures:** 20,000 outbox files, 30,000 records, and 1,000 or 500 serial publishes.
7. **Duplicates across files** (named per row above): forwarder failover appears in `forwarders.mjs` and `local-record`; queued-then-delivered in `forwarders.mjs` and `local.integration`; the server-gone and revoked `no-board` translation appears three or four times; the narrower-credential `not-granted` case twice.
8. **One case measures a duration.** A15 "a receiver started just after another woke the session waits out the interval..." asserts `calls[1].at - calls[0].at`, timed by the stand-in `codex`'s `Date.now`. That conflicts with TESTING.md's "no case reads a clock to learn how long something took".

# The unit tier against the unit-test rule

All 70 `*.test.mjs` files sit at `test/` top level. Helpers followed: `local/fake-board-entry.mjs` (writes files; `fakeBoardEntryIn`'s entry is run as a real process by whatever starts a forwarder from it), `local/started-forwarders.mjs` (`lsof` per look on macOS), `scratch.mjs` (mkdtemp under tmpdir), `run-board.mjs`/`supervisor.mjs` (spawn), `commands.mjs` (only copies when BOARD_COMMANDS_FROM=dist), `watchdog.mjs` (real `setTimeout` only as the watchdog), `clock.mjs` (virtual clock), `receiver/memory-board.mjs`, `nats/stub-connection.mjs` (in-memory). `systemClock` appears in pure files only as `BoardId.fresh(systemClock)` (reads `now()`, never sleeps).

## Impure files

| file | class | evidence (verbatim) | proposed home |
| --- | --- | --- | --- |
| agy-hook-door | IMPURE: spawns | `spawnSync(process.execPath, [hookCommand, ...args], ...)` | integration: the `board-agy-hook` command door |
| board-command | IMPURE: spawns, writes files | `mkdtempSync(path.join(tmpdir(), 'board-command-'))`, `writeFileSync(localConfig, ...)`, `spawnSync(process.execPath, [board, ...args], ...)`; a local board's port started through a stand-in entry, `const fake = await fakeBoardEntryIn(mkdtempSync(path.join(scratch, 'entry-')));` then `openBoard({ adapter: 'local', ... }, { env: {}, clock: steppedClock(), running: fake.running })`; `await endBoardProcesses(path.join(scratch, 'board'));` (`lsof`) | integration: the `board` CLI door (exit codes / JSON); the parse/refusal rules are already unit-testable in `src/command.mjs` + `src/subcommands.mjs` (single-command.test) |
| board-folder | IMPURE: writes files | `scratchFolders('deep-')`, `await mkdir(folder, { recursive: true })` | integration: local board folder door (modes, sticky bits, ownership in `src/local/board-folders.mjs`); the path layout of `src/local/board-folder.mjs` can be a pure unit |
| build | IMPURE: spawns, writes files | `mkdtempSync(path.join(tmpdir(), 'board-build-'))`, `spawnSync(process.execPath, [path.join(folder, 'scripts', 'build.mjs'), ...args], ...)` | integration: the `build` / `check:dist` script door |
| check-docs | IMPURE: spawns, writes files | `mkdtempSync(path.join(tmpdir(), 'check-docs-'))`, `spawnSync(process.execPath, [CHECK, folder], ...)` | integration: the `check:docs` script door (rules already pure in `scripts/docs-check.mjs`, see docs-check.test) |
| forwarder-record | IMPURE: writes files, spawns | `scratchFolders('board-forwarders-')`, `writeFileSync(path.join(folder, 'first.json'), serialiseForwarderRecord(...))`, `startSupervised(process.execPath, ['--input-type=module', '-e', script], ...)` (a forwarder killed while holding the claim lock) | unit of `src/local/forwarder-record.mjs` (liveness and renewal rule over values, as local-formats does) + integration: local forwarders-folder door, the claim lock (`src/local/claim-lock.mjs`) across processes included |
| forwarder-starter | IMPURE: spawns, writes files, real processes waited on | `const fake = await fakeBoardEntryIn(scratch);` then `forwarderStarter(board, { timing: timingOf(LEASES, clock), running: fake.running, env })`, whose `ensure()` spawns the stand-in through `launchDetached`; `await mkdir(root, { mode: 0o555 })`; `await realpath('/tmp')` as a folder another user owns; `eventually(signal, () => isRunning(pid), ...)` | pure unit of the starter's decisions (missing core) + integration: forwarder launch door (`src/local/forwarder-launch.mjs`) with the real `board` entry, not a stand-in |
| local-forwarder-lease | IMPURE: writes files, real SQLite | `writeInBoard(root, path.join(folder.grants, 'members.json'), ...)`, `writeFileSync(path.join(folder.forwarders, 'successor.json'), successor)`, `openRecordForWriting(file, options)`, `underClaimLock(folder.forwarders, ...)` (virtual and bounded clocks) | the idle, last-look and renewal rules are `forwarder-run.test`'s (pure, `src/forwarder/run.mjs`); the rest to integration: local forwarding door (`src/local/forwarding.mjs` over a real folder and record) |
| local-adapter-record | IMPURE: writes files, real SQLite locks, spawns | `scratchFolders('board-held-')`, `await writeFile(path.join(folder.forwarders, 'forwarder.json'), ...)`, `holder.exec('BEGIN EXCLUSIVE')`, `const starter = forwarderStarter(root, { timing, running: fake.running, env: {} });` (starts the stand-in entry), `await mkdir(folder.forwarders, { mode: 0o000 })` | integration: local adapter door (`src/local/adapter.mjs` over real sqlite) |
| local-armed-receiver | IMPURE: writes files | `await mkdtemp(path.join(tmpdir(), 'board-armed-'))`, `await writeFile(file, '{"receiver":"not an id"}')` | integration: local adapter door (receiver records); "last armed wins" rule could be a pure unit |
| local-files | IMPURE: writes files | `scratchFolders('board-files-')` | integration: atomic write door `src/local/files.mjs` |
| local-forwarding | IMPURE: writes files | `scratchFolders('board-forwarding-')` | integration: local forwarding pass `src/local/forwarding.mjs` |
| local-wake-records | IMPURE: writes files, real SQLite locks | `scratchFolders('wake-records-')`, `holder.exec('BEGIN IMMEDIATE')` | integration: `src/local/wake-records.mjs` door (version rule already pure in `src/wake-record.mjs`) |
| members-file | IMPURE: writes files, spawns | `await writeFile(file, '{"kind":"read"}')`, `execFileSync('mkfifo', [path.join(folder, 'pipe.json')])` | integration: members-file reader in `src/local/files.mjs` (owner/link/fifo checks need a real fs) |
| nats-keeper | IMPURE: writes files, opens unix socket | `await mkdtemp(path.join(tmpdir(), 'board-keeper-test-'))`, `createServer({ allowHalfOpen: true }, ...)`, `process.env.TMPDIR = longFolder` | integration: keeper socket door `src/nats/keeper.mjs` |
| os-users | IMPURE (2 of 3 tests): spawns | via `src/local/os-users.mjs` `execFileSync('id', ['-u', '--', name], ...)` | `userIdCache` test stays unit; `userIdsOf` tests to integration: OS user lookup door |
| outbox | IMPURE: writes files | `scratchFolders('board-outbox-')`, `await writeFile(path.join(outbox, requestName(index)), '{}')` | integration: outbox door `src/local/outbox.mjs`; bound/ordering rule over a name list could be a pure unit |
| record-store | IMPURE: writes files, spawns, SQLite locks | `scratchFolders('board-record-')`, `spawnSync(process.execPath, ['--input-type=module', '-e', script], ...)` (the killed-writer case), `holder.exec('BEGIN EXCLUSIVE')` | integration: `src/local/record-store.mjs` over sqlite |
| recorder-otlp | IMPURE: opens HTTP socket | `const server = createServer(async (request, response) => {` | test 1 (endpoint/key config) stays unit; rest integration: OTLP exporter door `src/recorder/otlp.mjs` |
| recorder-view | IMPURE: writes files, SQLite locks | `scratchFolders('board-view-')`, `await writeFile(text, 'not a database at all, ...')`; imports `./contract/recorder.mjs` (which imports `run-board.mjs`) | integration: view store `src/recorder/view.mjs` |
| recorder | IMPURE: writes files | `const file = path.join(await newScratch(), 'board.sqlite')` | unit of `src/recorder/recording.mjs` with an in-memory view fake, or integration: recorder over a sqlite view |
| sqlite | IMPURE: spawns | `spawnSync(process.execPath, ['--input-type=module', '-e', script], ...)` | integration: `src/local/sqlite.mjs` loader door |
| watchdog | IMPURE: spawns, writes files, socket, real time | `promisify(execFile)(process.execPath, ['--test', ...file], { env: { ...env, BOARD_TEST_WATCHDOG_MS: String(ms) }, ...})`, `writeFile(file, NEVER)`, `net.createServer().listen(0)` | integration: the test watchdog (test infrastructure); the "refuses own timeout" case stays unit |

## Pure files

PURE (no process, no fs write, no socket, no real wait; collaborators passed in): adapter, agy-hooks (fake `readFile`/`writeFile`), agy-stop, busy (virtual clock), clock, config (fake `readFile`), docs-check, folder-owner, forms, forwarder-run, forwarder, frame, grants, harness-rows (fake `readFile`), ids, lease, local-formats, local-requests, member-id, nats-catch-up, nats-credential, nats-forwarding, nats-library-contract (stub connection), nats-permissions, nats-reconnecting (fake connect), nats-requests, nats-revocation (fake `transport`, `usersOf`), nats-subjects, nats-wake-records, package (reads committed `package.json` once: allowed), position, read-door (fake `readFile`), receiver-presence, receiver-wakes, receiver (memory board), recorder-rows, recorder-spans, records, session-id, shape, single-command, submission, text-limit, timing, transcript, wake-record.

Caveat: receive-door is PURE by the I/O test but patches a global, against "no whole module is mocked or patched": `process.stdout.write = (chunk) => { written.push(String(chunk)); return true; };` (test of `finish` in `src/process-io.mjs`). Home: pass a writer into `finish`, or move that case to the receive command door.

## Slow files (measured, `node --test --test-reporter=tap`, file total `# duration_ms`)

- local-adapter-record: 5465 ms (tests 1/4/5/6: 782, 1843, 463, 1695 ms; virtual clock, but each virtual retry step does real SQLite work)
- build: 2631 ms (six tests 139-469 ms each, each spawns the build)
- watchdog: 1663 ms (nested `node --test` run: 1581 ms)
- board-command: 1454 ms (spawns `board` per case)
- check-docs: 1114 ms
- record-store: 1054 ms (lock-wait test 279 ms)

At `a95e96f`, one file at a time, at a one-minute load of 29 to 46 (another workload on the machine, so the figures measure the machine as much as the files): local-adapter-record 54973 ms, then 18927 ms on a second run (cases 1/4/5/6 at 2921, 7210, 2209, 6116 ms); board-command 7069 ms; local-forwarder-lease 3846 ms; forwarder-starter 3145 ms; forwarder-record 817 ms. Re-measure at a low load before relying on them.

Under 1 s but notable: outbox 583, local-wake-records 555, agy-hook-door 502, recorder-view 412, nats-requests 358 (pure; ~50 ms of each total is process start). Files not listed were not timed (pure, assumed fast).
