import { randomBytes } from 'node:crypto';
import { KINDS_ENDING_UNREAD } from '../outcomes.mjs';
import { orUnavailable } from './record-hold.mjs';

/** @returns {string} whether `column`, a fact's kind, is one that leaves its message no longer unread (`KINDS_ENDING_UNREAD`) */
export const endsUnread = (column) => `${column} IN (${KINDS_ENDING_UNREAD.map((kind) => `'${kind}'`).join(', ')})`;

/**
 * Every change a decision records is stamped with the number of the commit that recorded it: a post,
 * a fact, a post's leaving its recipient's unread messages and its acknowledgement, and a refusal. So
 * what the record held at any commit, and what one commit changed, are read from the record as it is now.
 *
 * Posts and facts take their places, `seq`, in one order, the order they were recorded in, as what a
 * thread is depends on whether a post came before or after a fact about it.
 *
 * Each post and fact also holds its ordinal in each source of a member's records it belongs to,
 * counted from 0 in the order they were recorded: a post its ordinal among its sender's posts and
 * among its recipient's, a fact its ordinal among the facts about its sender's posts and about its
 * recipient's. A fact's `kind` is the key it is held under (`factKey`): its kind, or its number in its message's log. A post
 * holds the thread it was posted in, and a fact that files a post the thread it filed it in, so the
 * posts that were ever in a thread are read by key. A post's `left_unread_in` is the commit of the first fact
 * recorded of it that ends its being unread (`endsUnread`), which recording the fact sets. So a page of a
 * source, a run of ordinals, is read by key, at a cost bounded by the page and not by the member's history.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS posts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    reply_to TEXT,
    thread TEXT NOT NULL,
    record TEXT NOT NULL,
    recorded_in INTEGER NOT NULL,
    acknowledged_in INTEGER,
    left_unread_in INTEGER,
    sent_ordinal INTEGER NOT NULL,
    received_ordinal INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS posts_by_commit ON posts (recorded_in);
  CREATE INDEX IF NOT EXISTS unacknowledged ON posts (recipient, seq) WHERE acknowledged_in IS NULL;
  CREATE INDEX IF NOT EXISTS unread ON posts (recipient, seq) WHERE left_unread_in IS NULL;
  CREATE INDEX IF NOT EXISTS acknowledged ON posts (acknowledged_in, recipient) WHERE acknowledged_in IS NOT NULL;
  CREATE INDEX IF NOT EXISTS left_unread ON posts (left_unread_in, recipient) WHERE left_unread_in IS NOT NULL;
  CREATE INDEX IF NOT EXISTS sent ON posts (sender, sent_ordinal);
  CREATE INDEX IF NOT EXISTS received ON posts (recipient, received_ordinal);
  CREATE INDEX IF NOT EXISTS received_in ON posts (recipient, recorded_in);
  CREATE INDEX IF NOT EXISTS left_unread_by ON posts (recipient, left_unread_in);
  CREATE INDEX IF NOT EXISTS acknowledged_by ON posts (recipient, acknowledged_in);
  CREATE INDEX IF NOT EXISTS posted_in ON posts (thread);
  CREATE TABLE IF NOT EXISTS facts (
    seq INTEGER PRIMARY KEY, about TEXT NOT NULL, kind TEXT NOT NULL, thread TEXT, record TEXT NOT NULL, recorded_in INTEGER NOT NULL,
    sender TEXT NOT NULL, recipient TEXT NOT NULL, sender_ordinal INTEGER NOT NULL, recipient_ordinal INTEGER NOT NULL,
    UNIQUE (about, kind)
  );
  CREATE INDEX IF NOT EXISTS facts_by_commit ON facts (recorded_in);
  CREATE INDEX IF NOT EXISTS facts_sent ON facts (sender, sender_ordinal);
  CREATE INDEX IF NOT EXISTS facts_received ON facts (recipient, recipient_ordinal);
  CREATE INDEX IF NOT EXISTS filed_in ON facts (thread) WHERE thread IS NOT NULL;
  CREATE TRIGGER IF NOT EXISTS a_post_leaves_the_unread AFTER INSERT ON facts WHEN ${endsUnread('NEW.kind')}
    BEGIN UPDATE posts SET left_unread_in = NEW.recorded_in WHERE id = NEW.about AND left_unread_in IS NULL; END;
  CREATE TABLE IF NOT EXISTS refusals (owner TEXT NOT NULL, request TEXT NOT NULL, code TEXT NOT NULL, why TEXT NOT NULL, of_one_message INTEGER NOT NULL, recorded_in INTEGER NOT NULL, PRIMARY KEY (owner, request)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS refusals_by_commit ON refusals (recorded_in);
  CREATE TABLE IF NOT EXISTS commits (only INTEGER PRIMARY KEY CHECK (only = 1), number INTEGER NOT NULL);
  INSERT OR IGNORE INTO commits (only, number) VALUES (1, 0);
  CREATE TABLE IF NOT EXISTS tokens (number INTEGER PRIMARY KEY, token TEXT NOT NULL);
`;

/**
 * How many random bytes a commit's token holds. A commit's token is made when the commit is, at
 * random, so it tells this record's commit from one of the same number, and the same rows, in
 * another history of the board, as a copy of the record taken earlier and put back makes. Commit 0,
 * the record before any decision, gets its token when the record is made, so it tells this record
 * from any other made for the board, even one that holds no commit yet.
 */
const TOKEN_BYTES = 16;

export const newToken = () => randomBytes(TOKEN_BYTES).toString('hex');

export const holdsTables = (database) => orUnavailable(() => database.prepare('SELECT count(*) AS tables FROM sqlite_master').get()).tables > 0;

export function makeTables(database) {
  database.exec(SCHEMA);
  database.prepare('INSERT OR IGNORE INTO tokens (number, token) VALUES (0, ?)').run(newToken());
}
