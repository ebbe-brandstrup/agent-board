import { listenOnce, postMessage, saidOfMember } from './adapter.mjs';
import { notingTheVersion, VERSION_SAID } from './answer-version.mjs';
import { attachmentsTaken } from './attachments.mjs';
import { memberBrief } from './agy/member-brief.mjs';
import { agyLaunchRecipe, agyPermissionRules, agySettings } from './agy/permissions.mjs';
import { commandTable, contractStated } from './contract.mjs';
import { fileRequest, finishRequest, placeRequest, reopenRequest } from './forwarder/requests.mjs';
import { answerOfFact, answerOfFinish, answerOfRead, answerOfReopen } from './forwarder/submission.mjs';
import { noThread } from './forwarder/thread-decisions.mjs';
import { A_GRANT_TAKES_A_NEW_CREDENTIAL } from './listing.mjs';
import { answerOfMembers } from './member-list.mjs';
import { answerOfPresence } from './member-state.mjs';
import { fieldsGiven } from './post-fields.mjs';
import { BoardId } from './ids.mjs';
import { BoardRefusal } from './refusal.mjs';
import { answerOfListing, answerOfThread } from './thread-answers.mjs';
import { isAThreadOfTheBoard, withDeclared, withSaid } from './turn-record.mjs';
import { DEFAULT_THREADS, MAX_THREADS } from './thread-listing.mjs';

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

/** How a command that asks for a fact about a post or a thread says that its request waits. */
const WAITS = "Where the request waits on the board, `queued` and `means` beside it: `queued` is `no-forwarder` where none was found to take it, or `unreachable`, with the board's own reason as `why`, where the board was lost or its forwarder failed; `means` says what becomes of it and what to do.";
const NOT_ITS_THREAD = 'the board holds no such thread, or no message to or from <id> was ever in it';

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
  prints: `One JSON value on standard output, exit 0; \`forward\` and \`keep\` print one a line while they run. A refusal prints { "refused": "<code>", "why" }, exit 1. A bad invocation prints { "refused": "bad-invocation", "why", "contract" }, exit 2. A subcommand that needs arguments, run with none, prints its contract, exit 2. ${VERSION_SAID}`,
  refuses: { 'bad-invocation': 'no subcommand, or one it does not have', 'board-failed': 'a fault no other code names; `why` says what' },
});

/**
 * Copies the files a post is sent with to where its recipient reads them, and none for a post refused before that
 * (`attachmentsTaken`).
 *
 * @returns {Promise<{ id: BoardId, attachments: string[] }>} the id to post under, which the copies are
 *   filed under, and each file as the recipient sees it
 */
async function attached(port, { from, to, id, files }, io) {
  const post = id ?? BoardId.fresh(io.clock);
  const listed = await port.members(from);
  const [lookUp] = await Promise.allSettled(id === undefined ? [] : [port.show(from, id)]);
  const { folder, plan } = attachmentsTaken({ from, to, post, listed, lookUp, paths: files.map(io.absolutePath) });
  await io.copyFiles(folder, plan.map(({ copy }) => copy));
  return { id: post, attachments: plan.map(({ seen }) => seen) };
}

/**
 * The `board` command's subcommands: the form each takes, its contract, and how it answers the
 * values read from that form. Each `run` takes those values and the command's `io`, and returns the
 * one JSON value to print.
 */
export const SUBCOMMANDS = commandTable(notingTheVersion({
  post: {
    form: '--from <id> --to <id> [--id <msg>] [--reply-to <msg>] [--thread <thread>] [--field <field>]... [--question <reference>] [--attach <file>]... [--timeout <ms>] <text>',
    does: 'Posts a message from one member to another, and waits, with no time limit while a forwarder runs unless --timeout <ms> is given, until the board has delivered it. With --timeout <ms>, the wait ends when the time limit arrives: if the request is on the board and not yet decided it answers `{ id, pending: true, means }` and the forwarder delivers it as normal; if the board was not reached before the request landed it refuses `no-board`, or `unconfirmed` where the write may have landed. A <text> of `-` is read from standard input. --reply-to names the message this one answers: it is then recorded answered, and read where the sender is its recipient. Without --thread it is in the thread of the message it answers, or starts one of its own, whose id is that of the message itself; --thread puts it in the thread of that id instead. --field <key>=<value>, as often as needed, gives it a field the board carries unread; --question <source>:<id> names the question it asks, where another system keeps it. --attach <file>, as often as needed, sends a file with it: the file is first copied into the folder the recipient has for files, under the id of the message, where the recipient reads it by the path the message names; the copy stays there whatever becomes of the post. --id is the id to post under, a ULID in capitals: 26 characters, the digits and the letters A to Z without I, L, O and U, the first no higher than 7, for example 01ARYZ6S41TSV4RRFFQ69G5FAV; without it the board makes one. Posting again under it with the same sender, recipient, parent, thread, fields, attachments and text is the same post, never a second one.',
    prints: "{ id, thread } once delivered. { id, pending: true, means } where --timeout ran out after the request was written to the board: `means` says what becomes of it and what to do. { id, queued, means } where the request waits on the board: `queued` is `no-forwarder` where none was found to take it, or `unreachable`, with the board's own reason as `why`, where the board was lost or its forwarder failed; `means` says what becomes of it and what to do.",
    refuses: { ...REQUEST_REFUSALS, 'too-large': "the text is over the board's limit; `why` gives it", retired: "the recipient is retired and takes no new posts; `why` names its successor, to write to instead, and not under an --id this refusal was given for", 'unknown-parent': '--reply-to names a message the board does not hold or the sender may not read', 'unknown-thread': "--thread names a thread the board does not hold, or whose first message is neither to nor from the post's sender or recipient", 'bad-field': 'a field is malformed, given twice, or `project` or `effort`, which the grants give; `why` says which', 'no-attachments': "--attach: the recipient's grants entry names no folder for files, or the folder is not there on this machine or cannot be written, so the recipient could not read them; nothing is posted", 'id-reused': 'the board holds a different post under --id, or another file was sent under it by the same name', unconfirmed: 'the board was lost, so the post may or may not be on it: post again with --id set to the `id` this refusal carries' },
    run: async ({ from, to, id, replyTo, thread, field, question, attach, timeout, text }, io) => {
      const message = { from, to, id, replyTo, thread, fields: fieldsGiven(field, question), text: text === '-' ? await io.readStdin() : text };
      const port = await io.port(timeout === undefined ? undefined : { timeout });
      return postMessage(port, attach === undefined ? message : { ...message, ...await attached(port, { from, to, id, files: attach }, io) });
    },
  },
  listen: {
    form: '--as <id> [--timeout <ms>]',
    does: 'Waits for the next message to <id> that no listen has taken yet, leaving out one <id> recorded itself, and takes it: the next listen gives the one after it, or gives it again where the board did not learn it was taken. It gives a message whatever became of it, one already read or returned to its sender included, and a message it gave stays unread until its caller marks it read with `board read`, so one that is not marked is returned if <id> is retired; `board facts` says what became of a message. A message already waiting is given at once, even with --timeout 0. Without --timeout it waits until one comes. The time to reach the board counts in --timeout. On a NATS board the server has 5 seconds at least to be reached, whatever --timeout is, and the look under way at the limit may take up to 10.25 seconds more; a server not reached, or one that left the last look unanswered, refuses it `no-board`.',
    prints: '{ id, from, thread, text, verifiedBy }, with the `project` and `effort` the grants place it under, the `fields` its sender gave it and, as `attachments`, the path of each file sent with it, where it has them; { none: true } at the timeout; { id, unreadable } for a message the board holds and cannot read, saying why: ask its sender to post it again.',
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
  file: {
    form: '<msg> <into> --as <id>',
    does: "Moves the message <msg> into the thread <into>, or, for `new`, into a thread of its own that it heads. The message stays as it was posted; the thread it was moved to last is the one it is in. Its sender may move it, the member that recorded it, and its recipient where its sender may record what that recipient says.",
    prints: `{ filed, thread }, the message and the thread it is in from then on, once recorded. ${WAITS}`,
    refuses: { ...REQUEST_REFUSALS, 'unknown-message': 'the board holds no such message, or <id> may not read it', 'not-granted': "<id> may read the message and not move it, or this operating-system user or the credential is not the member's", 'unknown-thread': "the board holds no such thread, or its first message is neither to nor from the message's sender or recipient" },
    run: async ({ msg, into, as }, io) => {
      const thread = into === 'new' ? msg : into;
      return answerOfFact({ filed: msg, thread }, await logged(io, as, msg, fileRequest({ thread })));
    },
  },
  place: {
    form: '<thread> --as <id> [--project <line>] [--effort <line>]',
    does: 'Says which project and effort the thread <thread> belongs to from now on, at least one of them, in place of what its messages were posted under.',
    prints: `{ placed, project, effort }, the thread and what was given, once recorded. ${WAITS}`,
    refuses: { ...REQUEST_REFUSALS, 'unknown-thread': NOT_ITS_THREAD },
    run: async ({ thread, as, project, effort }, io) => {
      if (project === undefined && effort === undefined) throw new BoardRefusal('bad-invocation', 'needs --project or --effort, or both');
      return answerOfFact({ placed: thread, project, effort }, await logged(io, as, thread, placeRequest({ project, effort })));
    },
  },
  finish: {
    form: '<thread> --as <id>',
    does: 'Records that the thread <thread> is finished for the member <id>, and for no other. `board reopen` takes it back.',
    prints: `{ finished }, the thread, once recorded. ${WAITS}`,
    refuses: { ...REQUEST_REFUSALS, 'unknown-thread': NOT_ITS_THREAD },
    run: async ({ thread, as }, io) => answerOfFinish(thread, await logged(io, as, thread, finishRequest())),
  },
  reopen: {
    form: '<thread> --as <id>',
    does: 'Records that the thread <thread>, finished for the member <id>, no longer is.',
    prints: `{ reopened }, the thread, once recorded. ${WAITS}`,
    refuses: { ...REQUEST_REFUSALS, 'unknown-thread': NOT_ITS_THREAD },
    run: async ({ thread, as }, io) => answerOfReopen(thread, await logged(io, as, thread, reopenRequest())),
  },
  ask: {
    form: '<ask> --as <id> [--message <msg>]',
    does: 'Says, during a turn of the member <id>, which ask of the owner the reply that ends the turn is for: the thread <ask>, `new` for one of its own, or `none` where it is for no ask of the owner, and then it is not posted unless the turn holds a message of the owner. Run it again to send the reply to one more ask. With --message it says instead which ask one of the messages the owner typed in this turn belongs to, `new` giving that message a thread of its own. Nothing is posted before the turn ends; what is not said is filed by default.',
    prints: '{ ask, message }, what was said, once it is kept for the end of the turn.',
    refuses: { ...MEMBER_REFUSALS, 'bad-invocation': '<ask> is not a thread id, `new` or `none`; --message is not a message typed in this turn, or is given with `none`', 'unknown-thread': 'the board holds no such thread, or no message to or from <id> is in it now' },
    run: async ({ ask, as, message }, io) => {
      const port = await io.port();
      const said = { ask: String(ask), message: message?.toString() };
      await port.changeTurn(as, async (record) => {
        const changed = withSaid(record, said);
        if (isAThreadOfTheBoard(record, said.ask)) {
          const posts = await port.thread(as, ask);
          if (!posts.some((post) => post.from?.equals(as) || post.to?.equals(as))) throw noThread(ask);
        }
        return changed;
      });
      return said;
    },
  },
  typed: {
    form: '--as <id> [--ref <reference>] <text>',
    does: 'Declares, before a program types <text> into the session of the member <id>, that the owner did not type it, so it is not posted as from the owner. A <text> of `-` is read from standard input. Each declaration covers one prompt of that text, whatever its line endings and the space around it, and may be made before the session has started. --ref <source>:<id> names where the program keeps the text; a post made of the reply then carries it.',
    prints: '{ declared: true } once it is kept.',
    refuses: { ...MEMBER_REFUSALS, 'too-large': "the text is over the board's limit for a message; `why` gives it", 'bad-field': '--ref is not two short lines; `why` says which' },
    run: async ({ as, ref, text }, io) => {
      const declared = { id: BoardId.fresh(io.clock).toString(), text: text === '-' ? await io.readStdin() : text, ...(ref === undefined ? {} : { ref }) };
      await (await io.port()).changeTurn(as, (record) => withDeclared(record, declared));
      return { declared: true };
    },
  },
  threads: {
    form: '--as <id> [--open] [--kind <kind>]... [--project <line>] [--effort <line>] [--of <id>] [--if-changed <text>] [--after <text>] [--limit <count>]',
    does: `Lists every thread the member <id> may see under its grants — threads with a message to or from <id>, and threads with a message from a member <id> may read or to a member whose inbox <id> may read — the one with the latest visible message first. Every limit given applies together: --open, those not finished for <id>; --kind, as often as needed, those of a kind, \`conversation\`, \`unfiled\` (replies nobody has filed yet) or \`aside\` (replies an agent marked as no part of a conversation), the first two without it; --project and --effort, those of the project and effort they were placed in, or started from; --of <id>, those holding a visible message to or from that member. --if-changed <text> takes the \`revision\` from an earlier listing and returns \`{ unchanged: true, revision }\` when nothing in the listing changed. --limit is how many to give, ${DEFAULT_THREADS} without it and ${MAX_THREADS} at most; 0 with --open gives the total alone. --after takes the \`next\` of the page before.`,
    prints: '{ threads, revision, next, total, means }, or { unchanged: true, revision } when --if-changed matches: each thread { id, project, effort, first, firstLine, last, lastFrom, unread, finished, filings, kind, participants }, `firstLine` being the first non-empty line of the thread\'s visible head post (left out where blank or unreadable), `unread` how many of its messages to <id> are unread, neither read nor returned to their sender (0 where <id> is not a party to the thread), `finished` whether it is for <id> (false where <id> is not a party), `filings` how many of its messages were filed which way, and `participants` the others in it, each as `board members` lists one, with { id, unreadable } in the place of a thread the listing cannot be read of; `revision` an opaque token to pass to --if-changed; `next` where more follow; `total`, { threads, unread }, on the first page with --open: how many threads match, and how many hold a message to <id> that is unread; `means` as `board members` gives it. On a NATS board what was just recorded shows a moment later.',
    refuses: { ...BOARD_REFUSALS, 'not-granted': 'the grants do not define <id>, no forwarder of a NATS board has published its list yet, or the NATS server refuses the credential', 'bad-position': '--after is not the `next` of a page' },
    run: async ({ as, open, kind: kinds, project, effort, of, ifChanged, after, limit }, io) => answerOfListing(await (await io.port()).threads(as, { open, kinds, project, effort, of, ifChanged, after, limit })),
  },
  thread: {
    form: '<thread> --as <id>',
    does: 'Shows the messages in the thread <thread> that the member <id> may read now — to or from <id>, or from a member <id> may read or to a member whose inbox <id> may read — whole.',
    prints: '{ posts }, oldest first, each as `board show` gives it with its `facts` as `board facts` gives them, and { id, unreadable } in the place of one the board holds and cannot read.',
    refuses: { ...BOARD_REFUSALS, 'unknown-thread': 'the board holds no such thread, or <id> may read no message in it now' },
    run: async ({ thread, as }, io) => answerOfThread(await (await io.port()).thread(as, thread)),
  },
  heartbeat: {
    form: '--as <id> [--ttl <ms>]',
    does: "Keeps a member that no harness runs listening for --ttl milliseconds, or for the board's presence lease without it. A member whose receiver is listening or whose session is working is left as it is.",
    prints: '{ present: true, until }, or { present: false, means } where the member is not present after it, as with a --ttl of 0; `means` says what to do. Either with `retiredTo`, the successor, where the member is retired, and `means` then says that it is and to write to the successor.',
    refuses: MEMBER_REFUSALS,
    run: async ({ as, ttl }, io) => {
      const { port, timing } = await io.board();
      return saidOfMember(port, as, answerOfPresence(await port.heartbeat(as, ttl ?? timing.leases.presence)));
    },
  },
  facts: {
    form: '<msg> --as <id>',
    does: "Shows what became of the message <msg>, to its sender or its recipient, or to a member that may read its sender's posts or its recipient's inbox.",
    prints: 'Each fact the board holds, with its time: { delivered, read, answered }, and `undeliverable`, { at, state, since, means }, where no session of the recipient was in reach to read it. `returned`, { at, successor, means }, where the recipient was retired with the message unread. `means` says what to do. It is given with `returned`, or with `undeliverable` where the message is not returned, and with neither once the message is read. `filed`, { thread, by, at }, where it was moved: the thread it is in now, and who moved it there last. { version } alone for a message the board does not hold or <id> may not read.',
    refuses: { ...BOARD_REFUSALS, 'bad-record': 'a fact of the message is held and cannot be read, or the board was made by another build' },
    run: async ({ msg, as }, io) => (await io.port()).facts(as, msg),
  },
  present: {
    form: '<id>',
    does: 'Looks whether the member <id> is present: in a turn, or listening.',
    prints: '{ present: true }, or { present: false, means }, `means` saying what that means for a message posted to the member and what to do. Either with `retiredTo`, the successor, where the member is retired, and `means` then says that it is and to write to the successor.',
    refuses: BOARD_REFUSALS,
    run: async ({ id }, io) => {
      const port = await io.port();
      const { present } = await port.present(id);
      return saidOfMember(port, id, answerOfPresence({ present }));
    },
  },
  state: {
    form: '<id>',
    does: 'Looks up what the member <id> is doing, to judge what becomes of a message posted to it.',
    prints: '{ state, since, means }: `working` in a turn, `listening` for messages, `deaf` with neither, or `offline` once its harness has ended; `since` is left out where it is unknown; `means` says what the state means for a message posted now, and what to do. With `retiredTo`, the successor, where the member is retired, whatever its session is doing, and `means` then says that it is and to write to the successor.',
    refuses: BOARD_REFUSALS,
    run: async ({ id }, io) => {
      const port = await io.port();
      return saidOfMember(port, id, await port.memberState(id));
    },
  },
  members: {
    form: '--as <id>',
    does: 'Lists the members that <id> may post to, to choose a recipient by who it is and by whether it is there to read. A grant of a prefix covers every member under it, one defined later and <id> itself included.',
    prints: '{ members, means }: `members` in the order of their ids, each { id, project, effort, role, files, recorded, state, since, retiredTo }, where a field its grants entry does not give is left out, as is `since` where it is unknown and `retiredTo` where the member is not retired; `files` is the folder files for it go in, `at` where you reach it and `seen` where it does; `recorded` is true where the grants let you record its messages, as a session does what its owner types; `state` is as `board state` gives it; `retiredTo` is the successor of a retired member; and `means` says once, for each state among those not retired, what it means for a message posted now, and what to do, and under `retired`, where any is, what being retired means.',
    refuses: { ...BOARD_REFUSALS, 'not-granted': 'the grants do not define <id>, no forwarder of a NATS board has published its list yet, or the NATS server refuses the credential' },
    run: async ({ as }, io) => answerOfMembers(await (await io.port()).members(as)),
  },
  posts: {
    form: '--as <id> --from <id>',
    does: 'Lists the posts the member --from sent, to a member --as that may read them.',
    prints: '{ posts }, oldest first, with { id, unreadable } in the place of one the board holds and cannot read.',
    refuses: MEMBER_REFUSALS,
    run: async ({ as, from }, io) => ({ posts: await (await io.port()).posts(as, from) }),
  },
  inbox: {
    form: '--as <id> [--of <id>] [--unread]',
    does: "Lists the messages sent to the member --of, or to --as itself without it, to see what waits for the member and what became of the rest. --as reads its own inbox without a grant, and another's where the grants let it. --unread lists only those neither read nor returned to their sender, one that could not be delivered among them. It changes nothing: a message listed stays unread, and still reaches the member's session or its listen.",
    prints: '{ inbox }, oldest first, each as `board show` gives it with its `facts` as `board facts` gives them, and { id, unreadable } in the place of one whose text or facts the board holds and cannot read.',
    refuses: { ...MEMBER_REFUSALS, 'not-granted': `the grants do not let --as read the inbox of --of, this operating-system user is not the one they name for --as, or the NATS server refuses the credential; ${A_GRANT_TAKES_A_NEW_CREDENTIAL}` },
    run: async ({ as, of = as, unread }, io) => ({ inbox: await (await io.port()).inbox(as, of, { unread }) }),
  },
  show: {
    form: '<msg> --as <id>',
    does: "Shows the message <msg> whole, to its sender or its recipient, or to a member that may read its sender's posts or its recipient's inbox.",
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
    refuses: { 'not-supported': INSTALLATION_REFUSALS['not-supported'], 'bad-credential': 'standard input is not what `board issue` printed for this board, or its `version` is not the one this build prints: issue the credential again with `board issue`', 'bad-config': BOARD_REFUSALS['bad-config'] },
    run: async (_, io) => {
      const { keep } = await io.board();
      if (keep === undefined) throw new BoardRefusal('not-supported', 'a keeper runs on the NATS board only');
      return keep({ input: await io.readStdin(), emit: io.emit, signal: io.stopSignal?.() });
    },
  },
  issue: {
    form: '--as <id> --grants <name>',
    does: 'Makes a credential for the member --as, under the grants tables in the folder --grants (NATS board only). It reads the account signing key from standard input, and connects once with the credential, so one it gives is one the server took as it was then set.',
    prints: '{ member, credential }, a secret: give it to `board keep` on standard input.',
    refuses: { ...INSTALLATION_REFUSALS, 'no-board': 'the server cannot be reached, or a connection with the new credential did not come about, and the credential is then not given; `why` says which, with its length and the server settings to look at', 'not-granted': 'the grants tables do not define the member, or the server refuses the signing key or the credential', 'bad-grants': 'a grants table cannot be read as one', 'too-large': "the member's grants make a credential longer than a server can be set to take; grant it fewer members" },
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
}));

/** Asks the board to record the member's word `request` on a post or a thread, and resolves to whether it is recorded, as `answerOfFact` takes it. */
async function logged(io, member, about, request) {
  return (await io.port()).recordInTheLog(member, { about, request });
}

async function installationOf(io) {
  const { installation } = await io.board();
  if (installation === undefined) throw new BoardRefusal('not-supported', 'credentials and the stream are for a NATS board only');
  return installation;
}
