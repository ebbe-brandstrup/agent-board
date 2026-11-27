/** The exit status of each outcome of a `board` invocation. */
export const EXIT = Object.freeze({ success: 0, refusal: 1, badInvocation: 2 });

/** The `board` command's subcommands, with the arguments each takes and what it does. */
export const SUBCOMMANDS = Object.freeze({
  post: {
    arguments: '--from <id> --to <id> [--reply-to <msg>] [--require-listener] <text>',
    does: 'Posts a message (a <text> of `-` reads it from standard input) and prints its id and thread once the board has stored it.',
  },
  listen: {
    arguments: '--as <id> [--timeout <ms>]',
    does: 'Waits for the next message to <id> and prints it, or { "none": true } at the timeout.',
  },
  read: { arguments: '<msg> --as <id>', does: 'Records that the message <msg> is in the session of its recipient <id>.' },
  heartbeat: { arguments: '--as <id> [--ttl <ms>]', does: 'Marks <id> present for the time to live.' },
  facts: { arguments: '<msg>', does: 'Prints when the message <msg> was delivered, read and answered.' },
  present: { arguments: '<id>', does: 'Prints whether the member <id> is present.' },
  forward: { arguments: '[--watch <ms>]', does: 'Runs the local board’s forwarder, printing one line per pass (local board only).' },
});

/**
 * Answers one invocation of the `board` command.
 *
 * @param {string[]} args the arguments after the command's name
 * @returns {{ exitCode: number, value: unknown }} the exit status and the one JSON value to print
 */
export function runCommand(args) {
  const [subcommand] = args;
  if (subcommand === '--help') return { exitCode: EXIT.success, value: help() };
  if (subcommand === undefined) return badInvocation('board needs a subcommand; see board --help');
  if (Object.hasOwn(SUBCOMMANDS, subcommand)) return badInvocation(`board ${subcommand} is not available in this build`);
  return badInvocation(`board has no subcommand ${JSON.stringify(subcommand)}; see board --help`);
}

function help() {
  return { usage: 'board <subcommand> [arguments]', subcommands: SUBCOMMANDS };
}

function badInvocation(why) {
  return { exitCode: EXIT.badInvocation, value: { refused: 'bad-invocation', why } };
}
