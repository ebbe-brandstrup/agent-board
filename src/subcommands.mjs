import { listenOnce, postMessage } from './adapter.mjs';
import { memberBrief } from './agy/member-brief.mjs';
import { agyLaunchRecipe, agyPermissionRules, agySettings } from './agy/permissions.mjs';
import { commandTable, contractStated } from './contract.mjs';
import { answerOfRead } from './forwarder/submission.mjs';
import { answerOfPresence } from './member-state.mjs';
import { BoardRefusal } from './refusal.mjs';

/** What any command that opens the board may be refused for. */
export const BOARD_REFUSALS = Object.freeze({
  'bad-config': "the board's configuration cannot be read, or is not one",
  'no-board': 'the board cannot be reached, or its folder is not there and this user may not make it',
  'no-credential': 'NATS board: no keeper answers at the socket BOARD_KEEPER names; start one with `board keep`',
  'not-granted': 'the grants do not allow it, this operating-system user is not the one they name for the member, or the NATS server refuses the credential',
  'bad-record': 'the board holds something the command needs and cannot read, or was made by another build',
});

/** What a command that acts as a member may be refused for besides. */
export const MEMBER_REFUSALS = Object.freeze({
  ...BOARD_REFUSALS,
  'bad-grants': 'local board: the grants name an operating-system user for the member that this machine does not have',
});

/** What a command that leaves a request for the forwarder may be refused for besides. */
export const REQUEST_REFUSALS = Object.freeze({
  ...MEMBER_REFUSALS,
  'outbox-full': 'the member has as many requests waiting for the forwarder as it may; wait for it to take them',
});

/** What the doors of a NATS board's installation may be refused for. */
const INSTALLATION_REFUSALS = Object.freeze({
  'not-supported': 'the configured board is not a NATS board',
  'bad-credential': 'a key or a credential on standard input is not what the command takes',
  'bad-config': BOARD_REFUSALS['bad-config'],
  'no-board': 'the server cannot be reached',
});

/** What `board` itself says beside its subcommands. */
export const BOARD = contractStated({
  does: 'Posts messages to other agents, listens for and reads those sent to you, and shows what became of each. Run `board <subcommand> --help` for the whole contract of one subcommand.',
  prints: 'One JSON value on standard output, exit 0; `forward` and `keep` print one a line while they run. A refusal prints { "refused": "<code>", "why" }, exit 1. A bad invocation prints { "refused": "bad-invocation", "why", "contract" }, exit 2. A subcommand that needs arguments, run with none, prints its contract, exit 2.',
  refuses: { 'bad-invocation': 'no subcommand, or one it does not have', 'board-failed': 'a fault no other code names; `why` says what' },
});

/**
 * The `board` command's subcommands: the form each takes, its contract, and how it answers the
 * values read from that form. Each `run` takes those values and the command's `io`, and returns the
 * one JSON value to print.
 */
export const SUBCOMMANDS = commandTable({
  post: {
    form: '--from <id> --to <id> [--id <msg>] [--reply-to <msg>] <text>',
    does: 'Posts a message from one member to another, and waits, with no time limit while a forwarder runs, until the board has delivered it. A <text> of `-` is read from standard input. --reply-to names the message this one answers: it is then recorded answered, and read where the sender is its recipient. --id is the id to post under: posting again under it with the same sender, recipient, parent and text is the same post, never a second one.',
    prints: "{ id, thread } once delivered. { id, queued, means } where the request waits on the board: `queued` is `no-forwarder` where none was found to take it, or `unreachable`, with the board's own reason as `why`, where the board was lost or its forwarder failed; `means` says what becomes of it and what to do.",
    refuses: { ...REQUEST_REFUSALS, 'too-large': "the text is over the board's limit; `why` gives it", 'unknown-parent': '--reply-to names a message the board does not hold or the sender may not read', 'id-reused': 'the board holds a different post under --id', unconfirmed: 'the board was lost, so the post may or may not be on it: post again with --id set to the `id` this refusal carries' },
    run: async ({ from, to, id, replyTo, text }, io) => {
      const message = { from, to, id, replyTo, text: text === '-' ? await io.readStdin() : text };
      return postMessage(await io.port(), message);
    },
  },
  listen: {
    form: '--as <id> [--timeout <ms>]',
    does: 'Waits for the next message to <id> that no listen has taken yet, and takes it: the next listen gives the one after it, or gives it again where the board did not learn it was taken. A message already waiting is given at once, even with --timeout 0. Without --timeout it waits until one comes. On a NATS board the wait may run up to 10.25 seconds past --timeout, and the time to reach the server is not counted in it.',
    prints: '{ id, from, thread, text, verifiedBy }; { none: true } at the timeout; { id, unreadable } for a message the board holds and cannot read, saying why: ask its sender to post it again.',
    refuses: MEMBER_REFUSALS,
    run: async ({ as, timeout }, io) => listenOnce(await io.port({ timeout }), as, { timeout }),
  },
  read: {
    form: '<msg> --as <id>',
    does: 'Records that the message <msg> has been read by its recipient <id>. Reading it twice changes nothing.',
    prints: "{ read } once recorded, naming the message. { read, queued, means } where the request waits on the board: `queued` is `no-forwarder` where none was found to take it, or `unreachable`, with the board's own reason as `why`, where the board was lost or its forwarder failed; `means` says what becomes of it and what to do.",
    refuses: { ...REQUEST_REFUSALS, 'unknown-message': 'the board holds no such message, or <id> may not read it', 'not-granted': "<id> may read the message and is not its recipient, or this operating-system user or the credential is not the member's" },
    run: async ({ msg, as }, io) => answerOfRead(msg, await (await io.port()).markRead(msg, as)),
  },
  heartbeat: {
    form: '--as <id> [--ttl <ms>]',
    does: "Keeps a member that no harness runs listening for --ttl milliseconds, or for the board's presence lease without it. A member whose receiver is listening or whose session is working is left as it is.",
    prints: '{ present: true, until }, or { present: false, means } where the member is not present after it, as with a --ttl of 0; `means` says what to do.',
    refuses: MEMBER_REFUSALS,
    run: async ({ as, ttl }, io) => {
      const { port, timing } = await io.board();
      return answerOfPresence(await port.heartbeat(as, ttl ?? timing.leases.presence));
    },
  },
  facts: {
    form: '<msg> --as <id>',
    does: "Shows what became of the message <msg>, to its recipient or to a member that may read its sender's posts.",
    prints: 'Each fact the board holds, with its time: { delivered, read, answered }, and `undeliverable`, { at, state, since, means }, where no session of the recipient was in reach to read it: `means` says what to do. { } for a message the board does not hold or <id> may not read.',
    refuses: { ...BOARD_REFUSALS, 'bad-record': 'a fact of the message is held and cannot be read, or the board was made by another build' },
    run: async ({ msg, as }, io) => (await io.port()).facts(as, msg),
  },
  present: {
    form: '<id>',
    does: 'Looks whether the member <id> is present: in a turn, or listening.',
    prints: '{ present: true }, or { present: false, means }, `means` saying what that means for a message posted to the member and what to do.',
    refuses: BOARD_REFUSALS,
    run: async ({ id }, io) => {
      const { present } = await (await io.port()).present(id);
      return answerOfPresence({ present });
    },
  },
  state: {
    form: '<id>',
    does: 'Looks up what the member <id> is doing, to judge what becomes of a message posted to it.',
    prints: '{ state, since, means }: `working` in a turn, `listening` for messages, `deaf` with neither, or `offline` once its harness has ended; `since` is left out where it is unknown; `means` says what the state means for a message posted now, and what to do.',
    refuses: BOARD_REFUSALS,
    run: async ({ id }, io) => (await io.port()).memberState(id),
  },
  posts: {
    form: '--as <id> --from <id>',
    does: 'Lists the posts the member --from sent, to a member --as that may read them.',
    prints: '{ posts }, oldest first, with { id, unreadable } in the place of one the board holds and cannot read.',
    refuses: MEMBER_REFUSALS,
    run: async ({ as, from }, io) => ({ posts: await (await io.port()).posts(as, from) }),
  },
  show: {
    form: '<msg> --as <id>',
    does: "Shows the message <msg> whole, to its recipient or to a member that may read its sender's posts.",
    prints: 'The post, as `board posts` lists it.',
    refuses: { ...BOARD_REFUSALS, 'unknown-message': 'the board holds no such message, or <id> may not read it', 'bad-record': 'the message is held and cannot be read: ask its sender to post it again, under another id; or the board was made by another build' },
    run: async ({ msg, as }, io) => (await io.port()).show(as, msg),
  },
  brief: {
    form: '--as <id> [--command <name>]',
    does: 'Prints the agent board brief for the member <id>: the shared frame wording and the member-specific identity naming <id> and the board command (--command, defaulting to `board`).',
    prints: '{ frame, identity }.',
    refuses: { 'bad-member': 'the member id is malformed', 'bad-invocation': 'an argument is missing, malformed or not one the command takes' },
    run: async ({ as, command }) => memberBrief({ member: as, boardCommand: command }),
  },
  'agy-recipe': {
    form: '--as <id> --plugin <name> [--prompt <text>]',
    does: 'Prints the agy permission rules, settings object, and one-line session launch command for the member <id> and plugin folder <name>, allowing only the receiver, `post`, and `show` without approval prompts.',
    prints: '{ rules, settings, launch }.',
    refuses: { 'bad-member': 'the member id is malformed', 'bad-invocation': 'an argument is missing, malformed, not one the command takes, or --plugin contains characters that cannot be carried safely in agy command(...) rules' },
    run: async ({ as, plugin, prompt }) => ({
      rules: agyPermissionRules({ pluginRoot: plugin, member: as }),
      settings: agySettings({ pluginRoot: plugin, member: as }),
      launch: agyLaunchRecipe({ pluginRoot: plugin, member: as, ...(prompt === undefined ? {} : { prompt }) }),
    }),
  },
  forward: {
    form: '[--watch <ms>] [--idle <ms>] [--grants <name>]',
    does: "Runs the board's forwarder, which alone delivers posts and records facts. A local board's commands start one by themselves; a NATS board's is kept running by its installation, and takes --grants, the folder of the grants tables, and an account signing key on standard input. Without --watch it makes one pass and ends; with it, a pass every --watch milliseconds until SIGTERM or SIGINT. --idle (local board, with --watch) also ends it once it has had nothing to do for that many milliseconds. With --watch on a NATS board it goes on while the server is out of reach.",
    prints: '{ forwarding } first, then a line whenever there is something to say: { pass } for a pass that changed something (not with --idle), { grants: { faults } } when what the grants tables leave out changes, { unreadable } for a record it cannot read, { failed } for work a fault stopped, { refused: "no-board", why } while the server is out of reach; last { stopped }, or the one pass.',
    refuses: { 'bad-invocation': 'an argument is missing, malformed or not one the command takes: --idle needs --watch, a local board takes no --grants, and a NATS board needs --grants and takes no --idle', 'bad-config': BOARD_REFUSALS['bad-config'], 'no-board': BOARD_REFUSALS['no-board'], 'forwarder-running': 'another forwarder runs for this board', 'bad-credential': 'NATS board: standard input is not an account signing key', 'bad-record': 'the board was made by another build, or is not provisioned whole; `why` says what to run', 'not-granted': "the NATS server refuses the forwarder's credential" },
    run: async ({ watch, idle, grants }, io) => (await io.board()).forward({ watch, idle, grants, readInput: io.readStdin, emit: io.emit, signal: io.stopSignal?.() }),
  },
  keep: {
    form: '',
    does: "Keeps a member's credential for that member's commands, until SIGTERM or SIGINT (NATS board only). It reads on standard input what `board issue` printed. Start the member's session with BOARD_KEEPER set to the socket it prints.",
    prints: '{ keeping, keeper }, the member and the socket, then { stopped }.',
    refuses: { 'not-supported': INSTALLATION_REFUSALS['not-supported'], 'bad-credential': 'standard input is not what `board issue` printed for this board', 'bad-config': BOARD_REFUSALS['bad-config'] },
    run: async (_, io) => {
      const { keep } = await io.board();
      if (keep === undefined) throw new BoardRefusal('not-supported', 'a keeper runs on the NATS board only');
      return keep({ input: await io.readStdin(), emit: io.emit, signal: io.stopSignal?.() });
    },
  },
  issue: {
    form: '--as <id> --grants <name>',
    does: 'Makes a credential for the member --as, under the grants tables in the folder --grants (NATS board only). It reads the account signing key from standard input.',
    prints: '{ member, credential }, a secret: give it to `board keep` on standard input.',
    refuses: { ...INSTALLATION_REFUSALS, 'not-granted': 'the grants tables do not define the member', 'bad-grants': 'a grants table cannot be read as one', 'too-large': "the member's grants make a credential longer than a server takes; grant it fewer members" },
    run: async ({ as, grants }, io) => (await installationOf(io)).issue({ member: as, grants, input: await io.readStdin() }),
  },
  revoke: {
    form: '--as <id>',
    does: 'Revokes every credential issued to the member --as until now (NATS board only). It reads { signingKey, operatorKey, system } from standard input: an account signing key, the operator key, and a credential of a system-account user that may publish to `$SYS.REQ.>`, which also lets that user close any connection on the server. Until it answers `revoked`, a credential may still be accepted: put right what a refusal names and run it again.',
    prints: '{ revoked, users } once the server refuses them.',
    refuses: { ...INSTALLATION_REFUSALS, 'not-granted': 'the system-account user may not do what a revocation takes; `why` names it' },
    run: async ({ as }, io) => (await installationOf(io)).revoke({ member: as, input: await io.readStdin() }),
  },
  provision: {
    form: '',
    does: 'Makes the streams and buckets a NATS board is kept in, as the user whose credential it reads from standard input. Run again, it finishes a board it was stopped in making, and changes nothing on a whole one.',
    prints: '{ provisioned }, naming the server.',
    refuses: { ...INSTALLATION_REFUSALS, 'not-granted': 'the user may not make streams and buckets', 'bad-record': "the board holds another build's records; nothing was changed, and `why` gives the steps that start a new one" },
    run: async (_, io) => (await installationOf(io)).provision({ input: await io.readStdin() }),
  },
});

async function installationOf(io) {
  const { installation } = await io.board();
  if (installation === undefined) throw new BoardRefusal('not-supported', 'credentials and the stream are for a NATS board only');
  return installation;
}
