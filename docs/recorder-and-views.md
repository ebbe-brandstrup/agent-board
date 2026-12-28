# Recorder, SQLite Views & OTLP Traces

The recorder (`board-recorder`) copies the board into a file you can search. It is a member that may only read, and copies what it reads — it never writes to the board and refuses to start (`may-post`) if granted any `address` permission.

## Setup

1. **Grant the recorder reading and nothing else.** Give the recorder `read` for members whose **sent** messages you want to copy, and `inbox` for members whose **received** messages you want to copy. Give it no `address` list:

   ```json
   {
     "members": {
       "run/builder": { "address": ["run/critic"] },
       "run/critic": { "address": ["run/builder"] },
       "run/recorder": {
         "read": ["run/builder", "run/critic"],
         "inbox": ["run/critic"]
       }
     }
   }
   ```

   On a NATS board, issue `run/recorder` a credential and run `board keep` for it just like any other member.

2. **Run it** (one-shot, or continuously with `--watch <ms>`):

   ```sh
   node /path/to/agent-board/dist/board-recorder.mjs --as run/recorder --watch 1000
   ```

On a local board, the view defaults to `board.sqlite` beside the board folder unless `--view <file>` names another path. On a NATS board, pass `--view <file>`.

## SQLite view schema

- **`messages` view** (over `posts`): one row per post with columns `id`, `place` (the board's own sequence order), `thread` (current thread), `posted_in` (original thread), `sender`, `recipient`, `reply_to`, `verified_by`, `recorded_by`, `project`, `effort`, `fields` (JSON), `attachments` (JSON), `filed_by`, `at`, and `text`.
- **`facts` table:** one row per fact with `id`, `message`, `kind`, `member`, `at`, `number` (for repeatable facts), and kind-specific columns:
  - `delivered`, `read`, `answered`
  - `undeliverable` (with `state`, `since`)
  - `returned` (with `successor`)
  - `filed` (with `thread`)
  - `placed` (with `project`, `effort`)
  - `finished`, `reopened`
- **Reading a thread in board order:** always order by `place` rather than `at` (clocks on different machines can disagree):

  ```sql
  SELECT * FROM messages WHERE thread = ? ORDER BY place;
  ```

- **Joining facts to messages:** a fact's sender, recipient, and thread come from `JOIN messages ON messages.id = facts.message`. A fact can occasionally arrive in the view before its message does.

## OTLP/HTTP trace export (e.g. Phoenix)

When `BOARD_OTLP_ENDPOINT` is set (for example `http://localhost:6006/v1/traces` for Phoenix, with optional `PHOENIX_API_KEY` as a bearer token), the recorder exports **spans** (a span is one entry in a tracing tool's timeline):

- **One span per message** and **one child span per fact** under its message (`board delivered`, `board undeliverable`, `board returned`, etc.), carrying `board.fact.kind` and kind-specific attributes (`board.fact.state`, `board.fact.since`, etc.).
- **Thread grouping:** every message in a thread shares one trace and sets `gen_ai.conversation.id` to the thread ID so trace viewers display the whole conversation together. A message later moved with `board file` stays on its original trace.
- **No network required when unset:** without `BOARD_OTLP_ENDPOINT`, nothing is sent. Unsent spans stay queued in the SQLite view and are flushed on the next pass once an endpoint is configured.

## View safety & repair

The view is strictly a copy, never a second source of truth. If a grant is narrowed or a grants table has a fault, already-recorded rows stay intact and recording resumes once access returns.

The recorder refuses (`bad-view`) to open:
- a file that is not a recorder view,
- another board's view,
- a view written in a different storage format, or
- a view read from this board before an older copy of the board was put back.

To rebuild or repair a view, stop `board-recorder`, delete the SQLite file along with its `-wal` and `-shm` files, and start it again — it replays the whole board cleanly from the start.
