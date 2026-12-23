import { listenOnce, postMessage } from './adapter.mjs';
import { formOf } from './forms.mjs';
import { BoardRefusal } from './refusal.mjs';

/**
 * The `board` command's subcommands as rows: the form each takes, what it does, and how it answers
 * the values read from that form. Each `run` takes those values and the command's `io`, and returns
 * the one JSON value to print.
 */
export const SUBCOMMANDS = Object.freeze({
  post: subcommand(
    '--from <id> --to <id> [--id <msg>] [--reply-to <msg>] <text>',
    'Posts a message (a <text> of `-` reads it from standard input) and prints its id and thread once the board has delivered it, waiting for that with no time limit while a forwarder runs, or its id and `queued` with why where it waits for a forwarder, which delivers it once one runs (`no-forwarder`, where no forwarder could be had, or `unreachable`, with the board\'s own reason as `why`, where the request was written and the board then could not be reached, or answered and refused every check of it, or the board\'s forwarder ended failing); once an id is printed the message is delivered however long that takes. Where the board could not be reached and the request may or may not be on it, the post is refused `unconfirmed` with its id, to post again with `--id`. `--id` is the id to post under: posting again under it, with the same sender, recipient, parent and text, is the same post, and with any of them different is refused `id-reused`. A post with `--reply-to` records, with its delivery, the message it replies to answered, where that message is not yet, and read, where the sender is that message\'s recipient and it is not yet read, since its recipient replies only to what it was shown.',
    async ({ from, to, id, replyTo, text }, io) => {
      const message = { from, to, id, replyTo, text: text === '-' ? await io.readStdin() : text };
      return postMessage(await io.port(), message);
    },
  ),
  listen: subcommand(
    '--as <id> [--timeout <ms>]',
    'Waits for the next message to <id> and prints it, or { "none": true } at the timeout. A message the board holds and cannot read is printed in its turn as { "id", "unreadable" }, saying why, and the next listen goes on past it: ask its sender to post it again. It looks at least once, so a message already waiting is printed whatever --timeout is, 0 included. It waits on what the board has published, so it goes on waiting while a local board\'s forwarder cannot serve the board\'s record, as where the record is damaged, and prints a message posted once the record is put right. On a NATS board the wait may run past --timeout, until the server has answered the look under way: by up to a quarter of a second with a server that answers at once, and by 10.25 seconds at most with a slow one or one that does not answer. Both --timeout and that limit are counted once the server is reached; reaching it has a limit of its own, the board\'s connection lease, 60 seconds unless the configuration sets it, after which the command exits refused `no-board`.',
    async ({ as, timeout }, io) => listenOnce(await io.port({ timeout }), as, { timeout }),
  ),
  read: subcommand(
    '<msg> --as <id>',
    'Records that the message <msg> is in the session of its recipient <id>; `queued` with why (`no-forwarder`, where no forwarder could be had, or `unreachable`, with the board\'s own reason as `why`, where the board was lost, or answered and refused every check, while waiting for its outcome, or the board\'s forwarder ended failing) where the board has the request and records it once a forwarder takes it.',
    async ({ msg, as }, io) => {
      const { recorded, ...waiting } = await (await io.port()).markRead(msg, as);
      return recorded ? { read: msg } : { read: msg, ...waiting };
    },
  ),
  heartbeat: subcommand(
    '--as <id> [--ttl <ms>]',
    'Keeps <id> listening for the time to live, the board\'s presence lease where --ttl is not given, as a member with no harness listens: it takes the member\'s record where the member is not present, and leaves a record whose receiver is listening or whose session is working to it. Prints whether the member is then present, and until when.',
    async ({ as, ttl }, io) => {
      const { port, timing } = await io.board();
      return port.heartbeat(as, ttl ?? timing.leases.presence);
    },
  ),
  facts: subcommand(
    '<msg> --as <id>',
    'Prints when the message <msg> was delivered, read and answered, when <id> is its recipient or may read its sender’s posts, and, where the board holds that no session of its recipient was in reach to read it, `undeliverable`: { at, state, since, means }, the recipient’s state then and since when, and what that means and what to do; nothing otherwise, as for a message the board does not hold. Refused `bad-record` where one of those facts is held and cannot be read.',
    async ({ msg, as }, io) => (await io.port()).facts(as, msg),
  ),
  present: subcommand(
    '<id>',
    'Prints whether the member <id> is present.',
    async ({ id }, io) => ({ present: (await (await io.port()).present(id)).present }),
  ),
  state: subcommand(
    '<id>',
    'Prints the state of the member <id>, since when, and what it means for a message posted to the member and what to do, { state, since, means }: `working` in a turn, `listening` with a waiter attached, `deaf` with neither, `offline` once its harness has ended; `since` is left out where it is unknown.',
    async ({ id }, io) => (await io.port()).memberState(id),
  ),
  posts: subcommand(
    '--as <id> --from <id>',
    'Prints the posts the member --from sent, when --as is granted to read them, one the board holds and cannot read as { "id", "unreadable" } in its place, saying why.',
    async ({ as, from }, io) => ({ posts: await (await io.port()).posts(as, from) }),
  ),
  show: subcommand(
    '<msg> --as <id>',
    'Prints the message <msg> whole, when <id> is its recipient or may read its sender’s posts. Refused `bad-record` where the board holds it and cannot read it: ask its sender to post it again, under another id.',
    async ({ msg, as }, io) => (await io.port()).show(as, msg),
  ),
  forward: subcommand(
    '[--watch <ms>] [--idle <ms>] [--grants <name>]',
    'Runs the board’s forwarder, the only writer of its record, printing a line for each pass that changed something, and { "grants": { "faults" } } whenever what the grants tables leave out changes, until it is stopped with SIGTERM or SIGINT. With --idle (local board only, and only with --watch) it stops by itself, once its passes have taken no request, and left no delivered message on the board waiting for its read or its undeliverable fact, for that many milliseconds, printing its start line, its grants lines and its stop line, and no line for each pass. On a NATS board it reads the grants tables in the folder --grants and the account signing key from standard input, and with --watch it keeps running while it cannot reach the server, printing { "refused": "no-board", "why" } when that starts and whenever the reason changes, and { "forwarding" } again once it reaches the server: while it cannot, posts wait, so put right what the reason names. It ends, refused `not-granted`, where the server refuses its credential, and does not start, refused `bad-record`, on a board whose records do not name the form this build reads: run `board provision`, which finishes a board not yet provisioned whole and says how to start a new one where another build made it. It also prints, once each, { "unreadable": { "record", "why" } } for what the board holds and it cannot read, and { "failed": { "at", "why" } } for what a fault of its own stopped it doing: either refuses at most the request that met it, and it goes on.',
    async ({ watch, idle, grants }, io) => (await io.board()).forward({ watch, idle, grants, readInput: io.readStdin, emit: io.emit, signal: io.stopSignal?.() }),
  ),
  keep: subcommand(
    '',
    'Keeps the credential `board issue` printed, read from standard input, for one member’s commands, which reach it through BOARD_KEEPER, printing { "keeping", "keeper" } with its socket first and { "stopped" } once SIGTERM or SIGINT stops it (NATS board only).',
    async (_, io) => {
      const { keep } = await io.board();
      if (keep === undefined) throw new BoardRefusal('not-supported', 'a keeper runs on the NATS board only');
      return keep({ input: await io.readStdin(), emit: io.emit, signal: io.stopSignal?.() });
    },
  ),
  issue: subcommand(
    '--as <id> --grants <name>',
    'Mints the credential of the member <id> under the grants tables in the folder --grants, signed by the account signing key read from standard input, and prints it for `board keep` (NATS board only).',
    async ({ as, grants }, io) => (await installationOf(io)).issue({ member: as, grants, input: await io.readStdin() }),
  ),
  revoke: subcommand(
    '--as <id>',
    'Revokes every credential issued to the member <id> until now, with { "signingKey", "operatorKey", "system" } read from standard input: the signing key that minted them, the operator key and a credential of a system-account user that may publish to `$SYS.REQ.>`, a permission that also lets it close any connection on the server. Refused `not-granted`, the reason naming the user and what it may not do, where it may not. A refusal that says a credential may still be accepted means the revocation is not known to be made: put right what it names and run it again, until it answers `revoked` (NATS board only).',
    async ({ as }, io) => (await installationOf(io)).revoke({ member: as, input: await io.readStdin() }),
  ),
  provision: subcommand(
    '',
    'Makes the streams and buckets the board writes, where they are not made already, as the user whose credential is read from standard input; run again, it finishes a board it was stopped in making, which no forwarder serves until then, and changes nothing on a whole one; refused `bad-record`, with nothing changed, for a board that holds another build’s records, which this build does not read, its reason giving the steps that start a new one (NATS board only).',
    async (_, io) => (await installationOf(io)).provision({ input: await io.readStdin() }),
  ),
});

async function installationOf(io) {
  const { installation } = await io.board();
  if (installation === undefined) throw new BoardRefusal('not-supported', 'credentials and the stream are for a NATS board only');
  return installation;
}

export function subcommand(form, does, run) {
  return Object.freeze({ arguments: form, does, form: formOf(form), run });
}
