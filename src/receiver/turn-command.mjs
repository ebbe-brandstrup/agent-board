import { Answer } from '../command.mjs';
import { BoardId } from '../ids.mjs';
import { endOfTurn, filingTurns, makePosts, ownerAmong, refusedForGood, TURN_END_LOOK_MS } from '../turn-door.mjs';
import { noteBesidePrompt } from '../turn-note.mjs';
import { withAllTold, withPrompt } from '../turn-record.mjs';
import { TURN_READERS } from '../turns/readers.mjs';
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
  prints: `At a prompt, { kept, id, context }: the id, and what the agent is told, which the harness gives it. Where the board does not answer within ${STEP_WAIT_MS / 1000} seconds, or --timeout milliseconds where that is shorter, { kept: false, why }, and the turn is filed at its end all the same. Its user is told of each message the board refused since the last prompt.`,
  refuses: { 'no-harness-process': "the hook of a turn's end cannot read the harness process to watch, so it could not tell that its session ended; the turn is filed at the session's next event" },
  run: async ({ member, harness, event: argument, timeout, harnessProcess: watching }, io) => {
    const input = await io.readStdin();
    const name = requireEventName(harness, { input, argument });
    const meaning = meaningOf(harness, name);
    if (harness.turns === undefined || !['turn-started', 'turn-ended'].includes(meaning)) return new Answer(NOTHING_KEPT);
    const event = jsonObjectOrUndefined(input);
    if (meaning === 'turn-started') return promptKept({ member, harness, event, name, until: stepDeadline(io.clock, timeout) }, io);
    if (watching === undefined) return hookAnswer(await io.detach({ input, harnessProcess: harnessToWatch(await io.harnessProcess()) }));
    return turnFiled({ member, harness, event, effects: io.receiverEffects({ watching }) }, io);
  },
});

async function promptKept({ member, harness, event, name, until }, io) {
  try {
    const done = await byDeadline(besideThePrompt({ member, harness, event, name }, io), until, io.clock);
    return done.late ? new Answer({ kept: false, why: GIVEN_UP }, { gaveUp: true }) : done.value;
  } catch (error) {
    if (refusedForGood(error) !== undefined) throw error;
    return new Answer({ kept: false, why: error.message });
  }
}

async function besideThePrompt({ member, harness, event, name }, io) {
  const { port } = await io.board();
  const owner = ownerAmong(await port.members(member));
  if (owner === undefined) return new Answer(NOTHING_KEPT);
  const read = turnsRead(harness, event, io);
  const current = event[harness.turns.turn];
  const file = filingTurns({ port, member, owner, turns: await read(), current, clock: io.clock });
  const id = BoardId.fresh(io.clock).toString();
  const text = TURN_READERS[harness.turns.kept].prompt(event[harness.turns.prompt]);
  let untold = [];
  const record = await port.changeTurn(member, async (now) => {
    const filed = await file(now);
    untold = filed.untold;
    return withPrompt(withAllTold(filed), { id, turn: current, text });
  });
  const context = noteBesidePrompt(record, { id, text, member, owner });
  return new Answer({ kept: true, id, ...(context === undefined ? {} : { context }) }, {
    ...(context === undefined ? {} : { context: { event: name, text: context } }),
    ...(untold.length === 0 ? {} : { told: untold.join('; ') }),
  });
}

async function turnFiled({ member, harness, event, effects }, io) {
  effects.serving();
  const { port } = await io.board();
  const owner = ownerAmong(await port.members(member));
  if (owner === undefined) return new Answer(NOTHING_KEPT);
  const current = event[harness.turns.turn];
  const turns = await endedTurns({ read: turnsRead(harness, event, io), current, effects });
  if (turns === undefined) return new Answer(NOTHING_KEPT);
  const record = await port.changeTurn(member, filingTurns({ port, member, owner, turns, current, clock: io.clock }));
  await makePosts({ port, member, owner, record });
  return new Answer({ kept: true });
}

/** The session's turns once the harness has recorded the end of `current`; undefined where it is left to a later event (`endOfTurn`). */
async function endedTurns({ read, current, effects }) {
  const from = effects.now();
  for (;;) {
    const { stopped, sessionEnded } = await effects.process();
    const next = endOfTurn(await read(), { current, harnessGone: sessionEnded, waited: effects.now() - from });
    if (next.file !== undefined) return next.file;
    if (stopped || next.leave) return undefined;
    await effects.sleep(TURN_END_LOOK_MS);
  }
}

/** Reads the session's turns as its harness's transcript gives them at each call. */
function turnsRead(harness, event, io) {
  const reader = TURN_READERS[harness.turns.kept].turns();
  const appended = io.entriesOf(event[harness.turns.transcript]);
  return async () => {
    for (const entry of await appended()) reader.take(entry);
    return reader.turns();
  };
}
