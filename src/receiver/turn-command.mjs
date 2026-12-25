import { Answer } from '../command.mjs';
import { BoardId } from '../ids.mjs';
import { endOfTurn, filingTurns, makePosts, ownerAmong, refusedForGood, TURN_END_LOOK_MS } from '../turn-door.mjs';
import { holdsWords, noteBesidePrompt } from '../turn-note.mjs';
import { withAllTold, withPrompt } from '../turn-record.mjs';
import { TURN_SOURCES } from '../turns/sources.mjs';
import { harnessDoor } from './commands.mjs';
import { harnessToWatch, hookAnswer } from './detached.mjs';
import { meaningOf, requireEventName } from './harness-rows.mjs';
import { jsonObjectOrUndefined } from './json-object.mjs';
import { GIVEN_UP, STEP_WAIT_MS, byDeadline, stepDeadline } from './step-wait.mjs';

/** What the door answers for an event, or a member, it keeps no conversation for. */
const NOTHING_KEPT = Object.freeze({ kept: false });

/**
 * `board-turn`: the door that keeps the owner's conversations with a session as threads, a door the
 * harness runs (`harnessDoor`). At a prompt it tells the agent what it needs to say which ask its reply
 * answers. At a turn's end it files the turn from the harness's own record of it (`turn-end.mjs`).
 *
 * A harness ends a turn only once every hook of its end has ended and none refused it, so a hook cannot
 * see the end it is run for. The hook therefore starts this command again apart from itself, which waits
 * for the harness to record the end, and ends at once.
 */
export const TURN = harnessDoor({
  name: 'board-turn',
  form: '[--event <name>] [--timeout <ms>] [--harness-process <process>]',
  does: [
    "Keeps the conversation of the member's owner with this session as threads on the board. The owner is the one member whose messages the grants let this one record; where there is none, it does nothing.",
    'At a prompt, it tells the agent the id the prompt takes on the board if the owner typed it, the owner\'s latest asks, and the command that says which of them the turn is for (`board ask`).',
    "At a turn's end it goes on apart from its harness, as --harness-process has it do, until the harness's own record says the turn ended, and then posts what the owner typed in it and the agent's closing reply. An end another hook refuses posts nothing. A turn whose end no event tells, such as one its user interrupts, is posted at the session's next turn's end, without a reply.",
  ].join(' '),
  prints: `At a prompt, { kept, ids, context }: the id of each prompt newly shown, and what the agent is told, which the harness gives it. Where the board does not answer within ${STEP_WAIT_MS / 1000} seconds, or --timeout milliseconds where that is shorter, { kept: false, why }, and the turn is filed at its end all the same. Its user is told of each message the board refused since the last prompt.`,
  refuses: { 'no-harness-process': "the hook of a turn's end cannot read the harness process to watch, so it could not tell that its session ended; the turn is filed at the session's next event" },
  run: async ({ member, harness, event: argument, timeout, harnessProcess: watching }, io) => {
    const input = await io.readStdin();
    const name = requireEventName(harness, { input, argument });
    const event = jsonObjectOrUndefined(input);
    if (harness.turns.prompted.includes(name)) return promptKept({ member, harness, event, name, until: stepDeadline(io.clock, timeout) }, io);
    if (meaningOf(harness, name) !== 'turn-ended') return new Answer(NOTHING_KEPT);
    if (watching === undefined) return hookAnswer(await io.detach({ input, harnessProcess: harnessToWatch(await io.harnessProcess()) }));
    return turnFiled({ member, harness, event, effects: io.receiverEffects({ watching }) }, io);
  },
});

/**
 * Starts `board-turn` apart from another command's hook, to file the turn once its harness has recorded its end.
 *
 * @param {{ input: string, harness: string, name: string }} ended the turn-end event, whole, the harness's row name and the event's name, which `--event` gives
 * @param {object} io
 * @returns {Promise<object>} how it began, as `hookAnswer` takes it
 * @throws {import('../refusal.mjs').BoardRefusal} `no-harness-process` as `harnessToWatch` refuses
 */
export async function fileApart({ input, harness, name }, io) {
  return io.detach({ input, harnessProcess: harnessToWatch(await io.harnessProcess()), command: { name: 'board-turn', args: ['--harness', harness, '--event', name] } });
}

/**
 * Keeps what a prompt event shows the session was given, and answers what its agent is told beside it.
 *
 * @param {{ member: import('../member-id.mjs').MemberId, harness: object, event: object, name: string, until: number, boardCommand?: string }} given `until` when the wait on the board ends, and `boardCommand` how a shell line of the agent's runs `board`
 * @param {object} io
 * @returns {Promise<Answer>} `context` where its agent is told something, `told` where its user is, and `gaveUp` where the board did not answer by `until`
 * @throws {import('../refusal.mjs').BoardRefusal} what the board refused for good (`refusedForGood`)
 */
export async function promptKept({ member, harness, event, name, until, boardCommand = 'board' }, io) {
  try {
    const done = await byDeadline(besideThePrompt({ member, harness, event, name, boardCommand }, io), until, io.clock);
    return done.late ? new Answer({ kept: false, why: GIVEN_UP }, { gaveUp: true }) : done.value;
  } catch (error) {
    if (refusedForGood(error) !== undefined) throw error;
    return new Answer({ kept: false, why: error.message });
  }
}

async function besideThePrompt({ member, harness, event, name, boardCommand }, io) {
  const source = TURN_SOURCES[harness.turns.kept];
  const turns = await turnsRead(source, event, io)();
  const current = source.turn(event, turns);
  const begun = await begunTurns(member, io);
  await begun.keep(current);
  const { port } = await io.board();
  const owner = ownerAmong(await port.members(member));
  if (owner === undefined) {
    await begun.letGo(await begun.held());
    return new Answer(NOTHING_KEPT);
  }
  const file = filingTurns({ port, member, owner, turns, current, begun: await begun.held(), clock: io.clock });
  let given = [];
  let untold = [];
  const record = await port.changeTurn(member, async (now) => {
    const filed = await file(now);
    untold = filed.untold;
    given = source.prompts(event, turns, filed).filter(holdsWords).map((text) => ({ id: BoardId.fresh(io.clock).toString(), text }));
    return given.reduce((held, { id, text }) => withPrompt(held, { id, turn: current, text }), withAllTold(filed));
  });
  await begun.letGo(record.filed);
  const context = given.length > 0 || source.begins(event) ? noteBesidePrompt(record, { prompts: given, member, owner, board: boardCommand }) : undefined;
  return new Answer({ kept: true, ids: given.map(({ id }) => id), ...(context === undefined ? {} : { context }) }, {
    ...(context === undefined ? {} : { context: { event: name, text: context } }),
    ...(untold.length === 0 ? {} : { told: untold.join('; ') }),
  });
}

async function turnFiled({ member, harness, event, effects }, io) {
  effects.serving();
  const { port } = await io.board();
  const owner = ownerAmong(await port.members(member));
  if (owner === undefined) return new Answer(NOTHING_KEPT);
  const source = TURN_SOURCES[harness.turns.kept];
  const ended = await endedTurns({ source, event, read: turnsRead(source, event, io), effects });
  if (ended === undefined) return new Answer(NOTHING_KEPT);
  const { turns, current } = ended;
  const { clock } = io;
  const wayIsClear = await makePosts({ port, member, owner, record: await port.turn(member), clock });
  const begun = await begunTurns(member, io);
  const record = await port.changeTurn(member, filingTurns({ port, member, owner, turns, current, begun: await begun.held(), clock }));
  await begun.letGo(record.filed);
  if (wayIsClear) await makePosts({ port, member, owner, record, clock });
  return new Answer({ kept: true });
}

/**
 * The turns this machine saw begin (`begunTurnsIn`). They only help where the board was out of reach as a session began, so a
 * machine that cannot keep them files every other turn all the same.
 */
async function begunTurns(member, { begunTurns: keptBegun, clock }) {
  const kept = await keptBegun(member);
  const orNone = (done, none) => done.catch(() => none);
  return {
    keep: async (turn) => {
      if (turn !== undefined) await orNone(kept.keep([turn]).then(() => kept.letGoStale(clock.now())));
    },
    held: () => orNone(kept.held(), []),
    letGo: (turns) => orNone(kept.letGo(turns)),
  };
}

/** The session's turns once the harness has recorded the end of the one the event is of, `current`; undefined where it is left to a later event (`endOfTurn`). */
async function endedTurns({ source, event, read, effects }) {
  const from = effects.now();
  let current;
  for (;;) {
    const { stopped, sessionEnded } = await effects.process();
    const turns = await read();
    current ??= source.turn(event, turns) ?? turns.at(-1)?.id;
    const next = endOfTurn(turns, { current, harnessGone: sessionEnded, waited: effects.now() - from });
    if (next.file !== undefined) return { turns: next.file, current };
    if (stopped || next.leave) return undefined;
    await effects.sleep(TURN_END_LOOK_MS);
  }
}

/** Reads the session's turns as its harness's record gives them at each call. */
function turnsRead(source, event, io) {
  const reader = source.reader();
  const appended = source.entries(event, io);
  return async () => {
    for (const entry of await appended()) reader.take(entry);
    return reader.turns();
  };
}
