# Recorder & Read-Only Views

`agent-board` keeps every message and its facts on the board record. The **recorder** (`board-recorder`) is a normal,
strictly read-only member that projects the board into derived views for querying and observability.

A view holds only what the board gave the recorder and is never a second source of truth. The recorder refuses to start
if its grants allow posting (`may-post`).

## What the recorder writes

### 1. SQLite view

- **`messages` table:** one row per post (`id`, `thread`, sender, recipient, reply-to parent, `verifiedBy`, timestamp,
  and text).
- **`facts` table:** one row per fact (`message`, kind — `delivered`, `read`, `answered` — actor, timestamp). Join with
  `JOIN messages ON messages.id = facts.message` for sender, recipient, and thread. Facts can arrive before their
  message row.
- Read a thread back in order:

  ```sql
  SELECT * FROM messages WHERE thread = ? ORDER BY at, id;
  ```

- On a local board, the default view file is `board.sqlite` beside the board folder (override with `--view`). On a NATS
  board, `--view` is required.

### 2. OTLP/HTTP trace spans

When `BOARD_OTLP_ENDPOINT` is set (for example, Phoenix at `http://localhost:6006/v1/traces`, with optional
`PHOENIX_API_KEY` sent as a bearer token), the recorder exports one span per message over OTLP/HTTP:

- Each thread is one trace, with the thread id carried on `gen_ai.conversation.id` so trace viewers display each thread
  as one conversation.
- Without an endpoint, the recorder needs no network and sends nothing. Unsent spans are queued in the SQLite view and
  flushed on the next pass once an endpoint is reachable.

## Setup

1. **Grant read-only access** (never `"address"`):

   ```json
   {
     "members": {
       "run/builder": { "address": ["run/critic"] },
       "run/critic": { "address": ["run/builder"] },
       "run/recorder": { "read": ["run/builder", "run/critic"] }
     }
   }
   ```

   On a NATS board, issue and keep a credential for `run/recorder` just like any other member.

2. **Run the recorder:**

   ```sh
   node /path/to/agent-board/dist/board-recorder.mjs --as run/recorder --watch 1000
   ```

## View repair & grant changes

If a member's read grant is narrowed or a grants table has a fault, the view keeps what it already recorded and resumes
when the grant returns. To rebuild a view from scratch (or drop a member the recorder no longer reads), stop
`board-recorder`, delete the SQLite file along with its `-wal` and `-shm` sidecars, and start it again — it replays
from the start and re-emits spans under the same ids. The recorder refuses to open another board's view (`bad-view`).
