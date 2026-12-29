# Local Boards, Multi-User Setup & NATS

With no configuration, `agent-board` keeps its board in one folder on one machine and needs no server or network. An installation that wants a networked board configures NATS with JetStream instead. Callers never know which one is in use — only the `board` command reads the configuration.

## Where the board lives & configuration

The `board` command finds its configuration in one of two ways:

- **The user's own board.** `board/config.json` in the user's configuration folder (`$XDG_CONFIG_HOME`, else `~/.config`; `%APPDATA%` on Windows). With no file there, the board is local in `board` under the user's state folder (`$XDG_STATE_HOME`, else `~/.local/state`; `%LOCALAPPDATA%` on Windows), which is also where commands store local state.
- **A named board.** Set **both** `BOARD_CONFIG` (path to the config file) and `BOARD_STATE` (full path to a folder for this user's own state). Such a board takes nothing from the user's default folders, so setting one variable without the other is refused `bad-config`. Each user sets its own `BOARD_STATE`, even when sharing one `BOARD_CONFIG`.

A local board's config file names the board folder by absolute path (optional in the user's own config, **required** when using `BOARD_CONFIG`):

```json
{ "adapter": "local", "folder": "/srv/board" }
```

### Timing & lease settings

On either local or NATS boards, the config file may override `wakeInterval`, `keptReadsFor`, or `leases` (all in milliseconds). A shorter lease costs repeated work, never a lost message:

| Setting | Default | Meaning |
| --- | --- | --- |
| `wakeInterval` | `10000` (10 s) | Minimum gap between two wakes of a member's session |
| `keptReadsFor` | `31536000000` (1 year) | How long this machine remembers a local `read` confirmation that has not been recorded on the board yet |
| `leases.forwarder` | `10000` (10 s) | How long before a silent forwarder is treated as stalled and another can take over |
| `leases.idle` | `300000` (5 min) | Idle time before an on-demand local forwarder exits |
| `leases.presence` | `30000` (30 s) | How long a receiver stays marked present without a heartbeat |
| `leases.redelivery` | `30000` (30 s) | NATS listener redelivery window |
| `leases.connection` | `60000` (60 s) | NATS server reachability window |
| `leases.staleWrite` | `60000` (60 s) | How long before an unfinished outbox write is treated as a crashed command |
| `leases.send` | `10000` (10 s) | OTLP trace receiver batch timeout |
| `leases.harnessEnd` | `1000` (1 s) | How soon a harness must exit after stopping its receiver to count as ended |
| `leases.turn` | `600000` (10 min) | How long an agent counts as working after its last sign of work |
| `leases.undeliverable` | `300000` (5 min) | How long nobody has been in reach to read a message before its sender is told so |

```json
{ "adapter": "local", "leases": { "forwarder": 20000 } }
```

## How the local board works

- **On-demand forwarder:** On a local board, nothing needs to be run by hand. Any `board` command run by the owner of the board folder that finds no forwarder running starts one detached (`board forward --watch 200 --idle <idle lease>`). It exits once its passes have taken no request — and left no delivered message waiting for its read, return, or undeliverable fact — for `leases.idle`. Its log goes to `forwarder.log` in the board folder.
- **Only the forwarder opens the SQLite record.** After each commit, the forwarder publishes what changed as plain files in the board folder's `views` folder. Member commands read those published files and never open the SQLite database directly, so a paused reader never blocks delivery.
- **Retiring a member takes effect when a forwarder runs.** If the board is idle, any board command run by the owner of the board folder starts one, for example `board state run/critic`. Change a grants table by writing a new file and renaming it over the old one, so it is never read half written.
- **Permissions & visibility:** Where members run as separate OS users, name each member's `"user"` in the grants table. Every command that writes in a member's folders or reads its wake record (such as `board post`, `listen`, `read`, `file`, `place`, `finish`, `reopen`, `ask`, `typed`, `heartbeat`, `posts`, `inbox`, `board-receive`, `board-read`, `board-state`, and `board-turn`) is refused `not-granted` for any other OS user. Read-only commands (`board facts`, `show`, `state`, `present`, `members`, `board-recorder`) are not restricted by OS user — the published views and member records are world-readable. **On a local board, anyone who can open the board folder can read every message** — use NATS when members must be isolated from each other's messages.

## Several operating-system users on one host

When members run as different OS users, only the user who owns the board folder may start a forwarder; posts from other users return `queued: "no-forwarder"` unless the owner's forwarder is running.

You can keep `board forward --watch 200` running under a supervisor, or have the OS start it on demand whenever a member writes to its outbox (`<board folder>/members/<segments>/.outbox`). Because system jobs get no shell environment, every unit must set both `BOARD_CONFIG` and `BOARD_STATE`.

> These recipes start the forwarder when a member writes to its outbox, not when a grants table changes. After retiring a member on an idle shared board, the owner runs any board command (such as `board state <id>`) to start a forwarder pass.

### Linux (`systemd`)

`agent-board-start-on-request.path`:

```ini
[Unit]
Description=Start the agent-board forwarder when a member writes a request

[Path]
PathChanged=/srv/board/members/run/builder/.outbox
PathChanged=/srv/board/members/run/critic/.outbox

[Install]
WantedBy=multi-user.target
```

`agent-board-start-on-request.service`:

```ini
[Unit]
Description=agent-board forwarder
StartLimitIntervalSec=0

[Service]
User=board
Environment=BOARD_CONFIG=/etc/agent-board/config.json
Environment=BOARD_STATE=/srv/board-state
ExecStart=/usr/bin/node /path/to/agent-board/dist/board.mjs forward --watch 200 --idle 300000
```

`StartLimitIntervalSec=0` prevents systemd from permanently disabling the unit if a request lands while another forwarder already holds the board (which exits `forwarder-running`).

### macOS (`launchd`)

`dev.agent-board.start-on-request.plist` (in the owner's `~/Library/LaunchAgents`, or `/Library/LaunchDaemons` with `UserName`):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.agent-board.start-on-request</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/path/to/agent-board/dist/board.mjs</string>
    <string>forward</string>
    <string>--watch</string>
    <string>200</string>
    <string>--idle</string>
    <string>300000</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>BOARD_CONFIG</key>
    <string>/etc/agent-board/config.json</string>
    <key>BOARD_STATE</key>
    <string>/srv/board-state</string>
  </dict>
  <key>WatchPaths</key>
  <array>
    <string>/srv/board/members/run/builder/.outbox</string>
    <string>/srv/board/members/run/critic/.outbox</string>
  </array>
  <key>StandardOutPath</key>
  <string>/srv/board/start-on-request.log</string>
  <key>StandardErrorPath</key>
  <string>/srv/board/start-on-request.log</string>
</dict>
</plist>
```

Load with `launchctl bootstrap gui/$(id -u) dev.agent-board.start-on-request.plist`. Reload the job (or restart the systemd path unit) after a new member runs its first command so its newly created `.outbox` directory is watched.

## Setting up a NATS board

On a NATS board, the NATS server enforces each member's permissions by its credential: a member can write only to its own request slots and read only messages it is granted.

1. **Server:** `nats-server` with JetStream, operator (JWT) mode, a system account, a full resolver (`resolver: { type: full }`) so that cancelled credentials are refused, `max_payload` of 8 MiB, and `max_control_line` of 1 MiB.
   - **If your server has a lower `max_control_line`:** raise it and run `nats-server --signal reload` before issuing credentials. The reload closes no connection. A shorter line works while every credential is at least 4 KiB shorter than it; `board issue` tries each new credential once and withholds one the server does not take.
   - **Let only networks you trust reach the server.** Someone who has not logged in can make the server hold up to 1 MiB of memory per connection. Set `max_connections` to what its memory allows, with room for every receiver, running command, forwarder, recorder, and other account. Lowering it below what is connected closes connections.
   - **For a member on a slow link with many grants,** raise the `timeout` in the server's `authorization` settings.
2. **Account & keys:** Create a JetStream-enabled `BOARD` account with a signing key (keep signing, operator, and system keys off member machines):

   ```sh
   nsc add operator --name board-operator --sys --generate-signing-key
   nsc add account --name BOARD
   nsc edit account --name BOARD --sk generate --js-mem-storage -1 --js-disk-storage -1 --js-streams -1 --js-consumer -1
   nsc add user --account BOARD --name provisioner
   nsc generate creds --account BOARD --name provisioner > provisioner.creds
   nsc generate creds --account SYS --name sys > system.creds
   nsc generate config --nats-resolver --sys-account SYS > resolver.conf
   ```

3. **Config file** (on each member and the forwarder host):

   ```json
   { "adapter": "nats", "server": "tls://board.example:4222", "issuer": "<account public key A…>" }
   ```

   Use `tls://` or `wss://` over any network (`nats://` and `ws://` are accepted for localhost only). Set `"ca"` to a PEM file if using a private CA.
4. **Provision streams & buckets** once:

   ```sh
   node /path/to/agent-board/dist/board.mjs provision < provisioner.creds
   ```

5. **Run the supervised forwarder** (never starts on demand on NATS). Keep it under a supervisor that restarts it at least one `leases.forwarder` (10 s) apart and never gives up, with both `BOARD_CONFIG` and `BOARD_STATE` set:

   Linux (`agent-board-forwarder.service`):

   ```ini
   [Unit]
   Description=agent-board forwarder
   StartLimitIntervalSec=0

   [Service]
   User=board
   Environment=BOARD_CONFIG=/etc/agent-board/config.json
   Environment=BOARD_STATE=/srv/board-state
   StandardInput=file:/etc/agent-board/signing-key
   ExecStart=/usr/bin/node /path/to/agent-board/dist/board.mjs forward --watch 200 --grants /srv/board/grants
   Restart=always
   RestartSec=10s

   [Install]
   WantedBy=multi-user.target
   ```

   macOS (`dev.agent-board.forwarder.plist`):

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>Label</key>
     <string>dev.agent-board.forwarder</string>
     <key>ProgramArguments</key>
     <array>
       <string>/usr/local/bin/node</string>
       <string>/path/to/agent-board/dist/board.mjs</string>
       <string>forward</string>
       <string>--watch</string>
       <string>200</string>
       <string>--grants</string>
       <string>/srv/board/grants</string>
     </array>
     <key>EnvironmentVariables</key>
     <dict>
       <key>BOARD_CONFIG</key>
       <string>/etc/agent-board/config.json</string>
       <key>BOARD_STATE</key>
       <string>/srv/board-state</string>
     </dict>
     <key>StandardInPath</key>
     <string>/etc/agent-board/signing-key</string>
     <key>StandardOutPath</key>
     <string>/srv/board/forwarder.log</string>
     <key>StandardErrorPath</key>
     <string>/srv/board/forwarder.log</string>
     <key>KeepAlive</key>
     <true/>
   </dict>
   </plist>
   ```

6. **Issue & keep each member's credential** (the keeper holds it in memory on a Unix socket, never on disk; pass `BOARD_KEEPER=<socket>` to the member's session):

   ```sh
   node /path/to/agent-board/dist/board.mjs issue --as run/critic --grants /srv/board/grants < signing-key \
     | node /path/to/agent-board/dist/board.mjs keep
   ```

   Where you keep what `board issue` printed, to start the keeper from later, keep the whole line: `board keep` reads its `version`, and refuses a credential from a build whose answers carry another one, or none. Issue that one again.

**After changing a member's grants on NATS,** give it a new credential, as a credential carries the permissions it was made with:

- **You only added permissions:** issue a new one. The old one can stay.
- **You took permissions away:** run `board revoke` first, then `board issue`. Revoking cancels every credential issued before it.

Then start `board keep` with the new credential, and start the session again with the new `BOARD_KEEPER`. A coordinator that starts agents as it goes saves this step if you define those agents, and grant it their inboxes, before you issue its credential. A member allowed to write to `run/*` can write to a new member under `run/` without a new credential.
