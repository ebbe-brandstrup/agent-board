import { listenOnce, postMessage } from './adapter.mjs';
import { formOf } from './forms.mjs';
import { BoardRefusal } from './refusal.mjs';

/** How long a heartbeat keeps its member present when `--ttl` is not given. */
export const DEFAULT_TTL_MS = 30_000;

/**
 * The `board` command's subcommands as rows: the form each takes, what it does, and how it answers
 * the values read from that form. Each `run` takes those values and the command's `io`, and returns
 * the one JSON value to print.
 */
export const SUBCOMMANDS = Object.freeze({
  post: subcommand(
    '--from <id> --to <id> [--reply-to <msg>] [--require-listener] <text>',
    'Posts a message (a <text> of `-` reads it from standard input) and prints its id and thread once the board has stored it.',
    async ({ from, to, replyTo, requireListener, text }, io) => {
      const message = { from, to, replyTo, requireListener, text: text === '-' ? await io.readStdin() : text };
      return postMessage(await io.port(), message);
    },
  ),
  listen: subcommand(
    '--as <id> [--timeout <ms>]',
    'Waits for the next message to <id> and prints it, or { "none": true } at the timeout.',
    async ({ as, timeout }, io) => listenOnce(await io.port(), as, { timeout }),
  ),
  read: subcommand(
    '<msg> --as <id>',
    'Records that the message <msg> is in the session of its recipient <id>; `queued` where the board has the request and records it once its forwarder takes it.',
    async ({ msg, as }, io) => {
      const { recorded } = await (await io.port()).markRead(msg, as);
      return recorded ? { read: msg } : { read: msg, queued: true };
    },
  ),
  heartbeat: subcommand(
    '--as <id> [--ttl <ms>]',
    'Marks <id> present for the time to live.',
    async ({ as, ttl = DEFAULT_TTL_MS }, io) => ({ present: true, ...(await (await io.port()).heartbeat(as, ttl)) }),
  ),
  facts: subcommand(
    '<msg>',
    'Prints when the message <msg> was delivered, read and answered.',
    async ({ msg }, io) => (await io.port()).facts(msg),
  ),
  present: subcommand(
    '<id>',
    'Prints whether the member <id> is present.',
    async ({ id }, io) => ({ present: await (await io.port()).present(id) }),
  ),
  posts: subcommand(
    '--as <id> --from <id>',
    'Prints the posts the member --from sent, when --as is granted to read them.',
    async ({ as, from }, io) => ({ posts: await (await io.port()).posts(as, from) }),
  ),
  show: subcommand(
    '<msg> --as <id>',
    'Prints the message <msg> whole, when <id> is its recipient or may read its sender’s posts.',
    async ({ msg, as }, io) => (await io.port()).show(as, msg),
  ),
  forward: subcommand(
    '[--watch <ms>]',
    'Runs the local board’s forwarder, printing a line for each pass that changed something, until it is stopped with SIGTERM or SIGINT (local board only).',
    async ({ watch }, io) => {
      const { forward } = await io.board();
      if (forward === undefined) throw new BoardRefusal('not-supported', 'the forwarder runs on the local board only');
      return forward({ watch, emit: io.emit, signal: io.stopSignal?.() });
    },
  ),
});

export function subcommand(form, does, run) {
  return Object.freeze({ arguments: form, does, form: formOf(form), run });
}
