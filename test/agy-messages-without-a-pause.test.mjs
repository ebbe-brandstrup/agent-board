import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { A_TURN_MS, agyProcess, BY_AGYS_WORD } from './support/values/agy-process.mjs';

/** Longer than a run takes to read a message it reads at all, and to be idle again after whatever was done to it. */
const LONG_MS = 60_000;
const LOOK_MS = 100;

/** Lets the time pass until `holds`, and says whether it did within `LONG_MS`. */
function passesUntil(agy, holds) {
  for (let passed = 0; passed < LONG_MS && !holds(); passed += LOOK_MS) agy.passes(LOOK_MS);
  return holds();
}

const postsAndWaits = (agy) => {
  const id = agy.posts();
  return passesUntil(agy, () => agy.isRead(id));
};

/** What twenty messages, each posted as the one before is read, leave of an agy whose agent works as `agent` says. */
function afterTwentyMessages(agent) {
  const agy = agyProcess(BY_AGYS_WORD);
  agy.opens('A', agent);
  agy.passes(A_TURN_MS);
  const read = Array.from({ length: 20 }, () => postsAndWaits(agy)).filter((each) => each).length;
  agy.passes(A_TURN_MS);
  return { read, receivers: agy.withReceivers(), mostSentBackInATurn: Math.max(...agy.sentBack()) };
}

test('S1 twenty messages, each posted as the last is read, are all read, a receiver runs, and no turn was sent back', () => {
  assert.deepEqual(afterTwentyMessages({}), { read: 20, receivers: ['A'], mostSentBackInATurn: 0 });
});

test('S3 all of it holds for an agent that answers each message alone and starts its receiver only at the next call', () => {
  assert.deepEqual(afterTwentyMessages({ leavesTheRequest: true }), { read: 20, receivers: ['A'], mostSentBackInATurn: 0 });
});

test('S6 an agent that answers in plain text a message shown with no request beside it is sent back once, and a receiver then runs', () => {
  const agy = agyProcess(BY_AGYS_WORD);
  agy.opens('A', { answersInText: true });
  agy.passes(A_TURN_MS);
  agy.postsAsAHookRuns();
  agy.prompts('A');
  agy.passes(A_TURN_MS);
  assert.deepEqual({ requested: agy.requested, unread: agy.unread(), sentBack: agy.sentBack(), receivers: agy.withReceivers() }, { requested: [1, 0, 0, 1, 0], unread: [], sentBack: [0, 1], receivers: ['A'] });
});

test('ATTACH4 after a failed call whose replacement receiver attaches and another conversation takes the member record unseen, the first conversation still asks for a receiver if its own ends handing nothing over', () => {
  const agy = agyProcess(BY_AGYS_WORD);
  agy.opens('A');
  agy.passes(A_TURN_MS);
  // A's receiver ends with no message, beginning a turn whose model call fails (`prompts` stays 1).
  // Timeline from here: t=700 Call 1 starts; t=2500 Call 1 fails & failed-turn-end sends back;
  // t=2800 Call 2 starts; t=4600 Call 2 starts A's replacement receiver r2; t=4900 Call 3 runs.
  agy.fails('A');
  agy.endsReceiverQuietly('A');
  // Open B at t=2850 so B's receiver attaches at t=4650 — after r2 (t=4600) and before A's Call 3 (t=4900).
  agy.passes(2_850);
  agy.opens('B');
  agy.passes(A_TURN_MS);
  // A's replacement receiver ends handing nothing over while B holds the member's record.
  agy.endsReceiverQuietly('A');
  agy.passes(A_TURN_MS);
  // Once B closes, A must have a receiver and stay reachable for a new post with nothing typed.
  agy.goes('B');
  agy.passes(BY_AGYS_WORD.settledMs);
  assert.deepEqual(agy.withReceivers(), ['A']);
  assert.equal(postsAndWaits(agy), true, 'post is read by A after B closes');
});

/** What a run may do to the conversation `name`; a step that waits for something says whether it came, and one that takes moments of its own is given them as fractions. */
const STEPS = {
  'a post': (agy) => { agy.posts(); },
  'a post, waited for': (agy) => postsAndWaits(agy),
  'a prompt': (agy, name) => { agy.prompts(name); },
  'a prompt whose call fails': (agy, name) => { agy.prompts(name); return failsOneCall(agy, name); },
  'a prompt a message lands in as its hooks run': (agy, name) => { agy.postsAsAHookRuns(); agy.prompts(name); },
  'a background command ends': (agy, name) => { agy.taskEnds(name); },
  'a background command ends, the call it begins failing': (agy, name) => { agy.taskEnds(name); return failsOneCall(agy, name); },
};

/** What a run may do where agy holds one conversation alone: a post is then handed to it, and so begins a call of it, and a take-up leaves no other. */
const STEPS_OF_ONE_ALONE = {
  'a post whose call fails': (agy, name) => { agy.posts(); return failsOneCall(agy, name); },
  'a prompt a message lands in as its hooks run, the call after it failing': (agy, name) => {
    agy.postsAsAHookRuns();
    agy.prompts(name);
    agy.passes(LOOK_MS);
    const allRead = passesUntil(agy, () => agy.unread().length === 0);
    return failsOneCall(agy, name) && allRead;
  },
  'agy taken up again': (agy, name) => { agy.restartsWith(name); },
  'agy taken up again, its first call failing': (agy, name) => { agy.restartsWith(name); return failsOneCall(agy, name); },
  'agy taken up again, stopped with Escape and prompted': (agy, name, { into, later }) => {
    agy.restartsWith(name);
    agy.passes(Math.floor(into * 1_700));
    agy.aborts(name);
    agy.passes(Math.floor(later * A_TURN_MS));
    agy.prompts(name);
  },
};

/** Has the conversation's next call fail, and a post be read after it, so no two calls in a row fail; says whether both came. */
function failsOneCall(agy, name) {
  agy.fails(name);
  const failed = passesUntil(agy, () => !agy.isToFail(name));
  return postsAndWaits(agy) && failed;
}

/** Numbers from 0 to below 1, the same for the same seed (mulberry32). */
function drawnFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The steps of the run `seed` names, out of `steps` and in one of `names` each, with how long after the one before it comes and the moments it takes. */
function stepsOf(seed, { names, steps }) {
  const draws = drawnFrom(seed);
  const oneOf = (list) => list[Math.floor(draws() * list.length)];
  return Array.from({ length: 12 }, () => ({ step: oneOf(Object.entries(steps)), of: oneOf(names), after: Math.floor(draws() * A_TURN_MS), into: draws(), later: draws() }));
}

/** What the run `seed` names leaves wrong where the agent of each of `names` works as `agent` says, a line each; none where all holds. */
function leftWrongAfter(seed, agent, { names, steps }) {
  const agy = agyProcess(BY_AGYS_WORD);
  for (const name of names) {
    agy.opens(name, agent);
    agy.passes(A_TURN_MS);
  }
  const neverCame = [];
  for (const { step: [what, does], of, after, ...moments } of stepsOf(seed, { names, steps })) {
    agy.passes(after);
    if (does(agy, of, moments) === false) neverCame.push(`${what}, in ${of}: what it waits for did not come`);
  }
  agy.passes(LONG_MS);
  const displaced = agy.turns.filter(({ by }) => by === 'newer-receiver');
  return [
    ...neverCame,
    ...(agy.withReceivers().length === 0 ? [`no receiver runs, and the member is ${agy.member().state}`] : []),
    ...(agy.unread().length > 0 ? [`never read: ${agy.unread()}`] : []),
    ...(Math.max(...agy.sentBack()) >= 10 ? [`a turn was sent back ${Math.max(...agy.sentBack())} times`] : []),
    ...(Math.max(...agy.requested) > 1 ? [`a model call carried ${Math.max(...agy.requested)} requests`] : []),
    ...(displaced.length > 0 ? [`receivers ended by a newer one: ${displaced.length}`] : []),
  ];
}

const ONE_CONVERSATION = { names: ['A'], steps: { ...STEPS, ...STEPS_OF_ONE_ALONE } };
const TWO_AT_WORK = { names: ['A', 'B'], steps: STEPS };

/** The agents that do as asked, by how each answers a message. */
const AGENTS = {
  'answers each message with a command': {},
  'answers in plain text a message shown with no request beside it': { answersInText: true },
  'answers each message alone and heeds a request at the next call': { leavesTheRequest: true },
};

/** The first few of 500 runs that leave something wrong. */
const wrongRuns = (agent, runs) => Array.from({ length: 500 }, (_, seed) => ({ seed, left: leftWrongAfter(seed, agent, runs) })).filter(({ left }) => left.length > 0).slice(0, 3);

for (const [does, agent] of Object.entries(AGENTS)) {
  test(`S2 an agent that ${does} stays in reach through any run of posts, prompts, single failed calls and take-ups`, () => {
    assert.deepEqual(wrongRuns(agent, ONE_CONVERSATION), []);
  });

  test(`S2 two conversations of one agy process at work at once, whose agent ${does}, stay in reach together, and neither is asked for two receivers in one call`, () => {
    assert.deepEqual(wrongRuns(agent, TWO_AT_WORK), []);
  });
}
