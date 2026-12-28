import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { A_TURN_MS, agyProcess, AT_THE_DEFAULT_LEASES, BY_AGYS_WORD, LONGER_THAN_A_LEASE_MS, WITHOUT_ITS_WORD } from './support/values/agy-process.mjs';

/**
 * What a user, a sender and agy itself do to a process of agy's conversations, by name. `first` is the conversation
 * opened first and `last` the one opened last, of those still there.
 */
const STEPS = {
  '/new': (agy, { next }) => agy.opens(next),
  '/new, aborted before its answer': (agy, { next }) => { agy.opens(next); agy.passes(100); agy.aborts(next); },
  '/new, whose claim the board does not take': (agy, { next }) => agy.opens(next, { claims: false }),
  '/btw, dismissed': (agy, { next }) => { agy.opens(next, { firesStart: false, listed: false }); agy.passes(A_TURN_MS); agy.goes(next); },
  '/btw, dismissed as it answers': (agy, { next }) => { agy.opens(next, { firesStart: false, listed: false }); agy.passes(2_000); agy.goes(next); },
  '/btw, dismissed, and a post at once': (agy, { next }) => { agy.opens(next, { firesStart: false, listed: false }); agy.passes(A_TURN_MS); agy.goes(next); agy.passes(100); agy.posts(); },
  'a prompt in the first': (agy, { first }) => agy.prompts(first),
  'a post': (agy) => agy.posts(),
  'a post, whose turn is aborted': (agy, { last }) => { agy.posts(); agy.passes(2_500); agy.aborts(last); },
  'a post, and the last is deleted before it reads it': (agy, { first, last }) => { agy.posts(); agy.passes(1_200); if (first !== last) agy.goes(last); },
  'a turn longer than a lease in the last, and two posts in it': (agy, { last }) => { agy.prompts(last, { modelMs: LONGER_THAN_A_LEASE_MS }); agy.passes(500); agy.posts(); agy.passes(LONGER_THAN_A_LEASE_MS - 1_000); agy.posts(); },
  'a post, then another as it is read': (agy) => { agy.posts(); agy.passes(2_500); agy.posts(); },
  'a post, then a prompt in the first as it is read': (agy, { first }) => { agy.posts(); agy.passes(1_200); agy.prompts(first); },
  'the last is deleted': (agy, { first, last }) => { if (first !== last) agy.goes(last); },
  'a background command of the first ends': (agy, { first }) => agy.taskEnds(first),
  'agy is killed, and the first taken up': (agy, { first }) => agy.restartsWith(first),
};

function done(steps, how) {
  const agy = agyProcess(how);
  agy.opens('A');
  agy.passes(A_TURN_MS);
  steps.forEach((step, index) => {
    const open = agy.open();
    STEPS[step](agy, { first: open[0], last: open.at(-1), next: 'BCDEFG'[index] });
    agy.passes(A_TURN_MS);
  });
  return agy;
}

/** Every sequence of `length` steps, each once. */
const sequences = (length) => (length === 0 ? [[]] : sequences(length - 1).flatMap((before) => Object.keys(STEPS).map((step) => [...before, step])));

/** How many things every sequence of each of `lengths` leaves wrong, and the first few. */
function wrongAfterAnyOf(lengths, how) {
  const wrong = lengths.flatMap(sequences).flatMap((steps) => wrongAfter(steps, how).map((each) => `${steps.join('; ')} -> ${each}`));
  return [wrong.length, wrong.slice(0, 5)];
}

/** What a sequence of steps leaves wrong, said in words; none where all holds. */
function wrongAfter(steps, how) {
  const agy = done(steps, how);
  agy.passes(how.settledMs);
  const served = agy.withReceivers();
  const wrong = [];
  const begunByAReceiver = agy.turns.filter(({ by }) => !['prompt', 'message', 'task'].includes(by));
  if (begunByAReceiver.length > 0) wrong.push(`turns begun by the end of a receiver that handed nothing over: ${JSON.stringify(begunByAReceiver)}`);
  const twice = agy.handed.filter(({ whileHeldBy }) => whileHeldBy.length > 0);
  const past = agy.handed.filter(({ pastTheLastPrompted }) => pastTheLastPrompted !== undefined);
  if (past.length > 0) wrong.push(`handed to another than the last prompted: ${JSON.stringify(past)}`);
  if (twice.length > 0) wrong.push(`handed twice: ${JSON.stringify(twice)}`);
  if (served.length === 0) {
    // A conversation whose turn was aborted as it was woken has no receiver until it is prompted again, as with one alone.
    return steps.includes('a post, whose turn is aborted') ? wrong : [...wrong, `no receiver runs, with ${agy.open()} open`];
  }
  if (agy.lost().length > 0) wrong.push(`never read, and held by no conversation: ${agy.lost()}`);
  const { state, of } = agy.member();
  if (state === 'deaf' || !served.includes(of)) wrong.push(`the member is ${state} for ${of}, with receivers in ${served}`);
  if (of !== agy.lastPromptedToServe()) wrong.push(`${of} serves, ${agy.lastPromptedToServe()} was prompted last of those that can`);
  const id = agy.posts();
  agy.passes(A_TURN_MS);
  const to = agy.handed.filter((each) => each.id === id).map((each) => each.to);
  if (to.length !== 1 || to[0] !== of || !agy.isRead(id)) wrong.push(`a post was handed to ${JSON.stringify(to)}, the member's state being of ${of}`);
  agy.passes(how.turnLease);
  if (agy.member().state !== 'listening') wrong.push(`the member is ${agy.member().state} once the claim of an aborted turn has lapsed`);
  return wrong;
}

test('A25 whatever is opened, prompted, posted, aborted, dismissed and deleted in agy, and whether it is killed, in any order of three, its member is reachable while a conversation has a receiver, one conversation is handed each message, the state is of the one that serves, and none is given a turn by another', () => {
  assert.deepEqual(wrongAfterAnyOf([0, 1, 2, 3], BY_AGYS_WORD), [0, []]);
});

test("A25 all of it holds, a turn's lease later, where agy says nothing of its conversations", () => {
  assert.deepEqual(wrongAfterAnyOf([0, 1, 2], WITHOUT_ITS_WORD), [0, []]);
});

/**
 * Which conversation is handed a post made as the user presses Escape in `A`, opened last and long at work, while `B` and
 * then `C`, opened before it, stand by, `C` since a long turn of its own, so the two look at different moments.
 */
function servedAfterEscape({ betweenTheOthers, longerTurn, intoTheTurn }) {
  const agy = agyProcess(AT_THE_DEFAULT_LEASES);
  agy.opens('B');
  agy.passes(8_000 + betweenTheOthers);
  agy.opens('C');
  agy.passes(9_000);
  agy.prompts('C', { modelMs: 60_000 + longerTurn });
  agy.passes(500);
  agy.posts();
  agy.passes(1_500);
  agy.opens('A');
  agy.passes(9_000);
  agy.prompts('A', { modelMs: 3_600_000 });
  agy.passes(1_000);
  agy.posts();
  agy.passes(75_000 + intoTheTurn);
  agy.aborts('A');
  const id = agy.posts();
  agy.passes(60_000);
  return agy.handed.find((each) => each.id === id)?.to;
}

const everyMs = (step, before) => Array.from({ length: Math.ceil(before / step) }, (_, index) => index * step);

test('A25 a post made as Escape ends a long turn goes to the conversation prompted last of those that stand by, whichever of them looks first', () => {
  const served = everyMs(600, 2_000).flatMap((betweenTheOthers) => everyMs(900, 10_000).flatMap((longerTurn) => everyMs(1_000, 10_000).map((intoTheTurn) => servedAfterEscape({ betweenTheOthers, longerTurn, intoTheTurn }))));
  assert.deepEqual([...new Set(served)], ['C']);
});
