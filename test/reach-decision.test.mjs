import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { countsAsPrompted, lastReceiver, reachDecision, reachNow, seenNow } from '../src/agy/reach-decision.mjs';

const THIS_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const ANOTHER_PROCESS = Object.freeze({ ...THIS_PROCESS, pid: 4343 });
const here = { conversation: 'conversation-b', harness: THIS_PROCESS };
const presentFor = (session, harness = THIS_PROCESS) => ({ present: true, receiverAttached: true, session, harness });
const absentFor = (session) => ({ ...presentFor(session), present: false, receiverAttached: false });
const ABSENT = { present: false, receiverAttached: false };
const at = (armed, prompts) => ({ armed, prompts });

/** Every moment one of agy's hooks may ask at, in the order of the columns of `ASKED`. */
const TRIGGERS = ['session-start', 'first-model-call', 'later-model-call', 'turn-end', 'failed-turn-end'];
/** What the hooks have seen where the record's receiver is the one the agent started last. */
const OF_THE_ONE_STARTED_LAST = { run: 'run-1', inherited: null, task: 't2', armed: 'r2', before: 'r1' };
const NOTHING_STARTED = { seen: { run: 'run-1', inherited: null, task: null, armed: null, before: null }, runs: false };

const ASKED = {
  runs: ['nothing', 'nothing', 'nothing', 'nothing', 'nothing'],
  'ended-untold': ['start', 'start', 'start', 'nothing', 'start'],
  none: ['start', 'start', 'start', 'start', 'start'],
};
const own = { present: true, receiverAttached: false, session: 'conversation-b', harness: THIS_PROCESS };
const LAST_RECEIVER = {
  runs: { presence: { ...own, receiverEnded: false }, runs: true },
  'ended-untold': { presence: { ...own, receiverEnded: true }, runs: true },
  none: { presence: { ...own, receiverEnded: true }, runs: false },
};

/** What each trigger is answered for a conversation prompted, and with a receiver attached, since it was last asked. */
const answersOf = (facts) => TRIGGERS.map((trigger) => reachDecision({ here, trigger, now: at('r2', 2), told: { [trigger]: at('r1', 1) }, seen: OF_THE_ONE_STARTED_LAST, ...facts }));

test('REACH1 agy is asked for a receiver by what its last one does and the moment its hook runs at', () => {
  for (const [does, facts] of Object.entries(LAST_RECEIVER)) assert.deepEqual(answersOf(facts), ASKED[does], does);
});

test('REACH2 a receiver whose lease lapsed with no end recorded counts as running, its member present or not', () => {
  for (const present of [true, false]) assert.deepEqual(answersOf({ presence: { ...own, present, receiverEnded: false }, runs: true }), ASKED.runs, `present: ${present}`);
});

test('REACH3 a receiver that ended before it attached counts as running until agy says it ended, and is then asked for', () => {
  const opened = seenNow(undefined, { run: 'run-1', task: null, armed: null });
  const seen = seenNow(opened, { run: 'run-1', task: 't1', armed: null });
  const presence = { ...own, present: false, receiverEnded: false };
  assert.deepEqual(answersOf({ presence, seen, runs: true }), ASKED.runs, 'agy has not told of the end');
  assert.deepEqual(answersOf({ presence, seen, runs: false }), ASKED.none, 'agy has told of the end');
});

test('REACH8 REACH9 whose end the record holds is told by which receiver was attached while an earlier one was the last started', () => {
  const ended = (armed, seen) => lastReceiver({ presence: { ...own, receiverEnded: true, receiver: armed }, here, seen, runs: true });
  const run = 'run-1';
  const opened = seenNow(undefined, { run, task: null, armed: null });
  const first = seenNow(opened, { run, task: 't1', armed: 'r1' });
  const again = seenNow(first, { run, task: 't1', armed: 'r1' });
  const next = seenNow(again, { run, task: 't2', armed: 'r1' });
  const attached = seenNow(next, { run, task: 't2', armed: 'r2' });
  assert.deepEqual([ended('r1', first), ended('r1', again), ended('r1', next), ended('r2', attached)], ['ended-untold', 'ended-untold', 'runs', 'ended-untold']);
  const takenUp = seenNow(undefined, { run: 'run-2', task: 't2', armed: 'r2' });
  assert.deepEqual([ended('r2', takenUp), ended('r2', seenNow(takenUp, { run: 'run-2', task: 't2', armed: 'r2' }))], ['none', 'none']);
});

test("REACH8 a call asked while its receiver's end was still untold, which then fails before agy shows that end, is sent back once", () => {
  const facts = { run: 'run-1', task: 't1', armed: 'r1' };
  const presence = { ...own, receiverEnded: true };
  const atTheCall = seenNow(seenNow(undefined, { run: 'run-1', task: null, armed: null }), facts);
  const now = at('r1', 1);
  assert.equal(reachDecision({ presence, here, trigger: 'later-model-call', now, told: { 'later-model-call': at(null, 1) }, seen: atTheCall, runs: true }), 'start');
  const failed = { presence, here, trigger: 'failed-turn-end', now, seen: seenNow(atTheCall, facts), runs: true };
  assert.deepEqual([{ 'later-model-call': now }, { 'failed-turn-end': now }].map((told) => reachDecision({ ...failed, told })), ['start', 'nothing']);
});

test('REACH9 a receiver started and not yet attached is not asked for again at any moment, though the record holds the end of the one before it', () => {
  const run = 'run-1';
  const before = seenNow(seenNow(undefined, { run, task: null, armed: null }), { run, task: 't1', armed: 'r1' });
  const started = seenNow(before, { run, task: 't2', armed: 'r1' });
  for (const seen of [started, seenNow(started, { run, task: 't2', armed: 'r1' })]) assert.deepEqual(answersOf({ presence: { ...own, receiverEnded: true }, seen, runs: true }), ASKED.runs);
});

test('REACH11 a receiver an earlier agy process started counts as none though nothing tells its end: asked for at the first call, at the end of the turn, failed or not, and after the next prompt', () => {
  const leftBy = (presence) => {
    const facts = { task: 't1', armed: 'r1' };
    const takenUp = seenNow(undefined, { run: 'run-2', ...facts });
    const later = seenNow(takenUp, { run: 'run-2', ...facts });
    const asked = (trigger, seen, prompts, last) => reachDecision({ presence, here, trigger, now: at('r1', prompts), told: { [trigger]: last }, seen, runs: true });
    const askedAtTheCall = at('r1', 2);
    return [
      asked('first-model-call', takenUp, 2, undefined),
      asked('turn-end', later, 2, undefined),
      asked('failed-turn-end', later, 2, undefined),
      asked('later-model-call', later, 2, askedAtTheCall),
      asked('first-model-call', later, 3, askedAtTheCall),
    ];
  };
  for (const receiverEnded of [true, false]) assert.deepEqual(leftBy({ ...own, receiverEnded }), ['start', 'start', 'start', 'nothing', 'start'], `its end recorded: ${receiverEnded}`);
});

test('REACH13 a look that cannot read its agy process leaves a running receiver running, in that look and in the next, whichever look failed first', () => {
  const run = 'run-1';
  const facts = { task: 't1', armed: 'r1' };
  const doesAfter = (...runs) => {
    let seen;
    return runs.map((each, index) => {
      seen = seenNow(seen, { run: each, ...(index === 0 ? { task: null, armed: null } : facts) });
      return lastReceiver({ presence: { ...own, receiverEnded: false }, here, seen, runs: index > 0 });
    });
  };
  assert.deepEqual(doesAfter(run, run, null, run), ['none', 'runs', 'runs', 'runs']);
  assert.deepEqual(doesAfter(null, run, run), ['none', 'runs', 'runs']);
  assert.deepEqual(doesAfter(run, null, run), ['none', 'runs', 'runs']);
});

/** What the hooks of one conversation tell its agent in turn, each a later model call unless it says otherwise, and given what the one before it kept, as its file holds it. */
function toldInTurn(...hooks) {
  let kept;
  return hooks.map((facts) => {
    const { briefs, asks, keeps } = reachNow(kept, { trigger: 'later-model-call', here, started: undefined, prompts: 1, ...facts });
    kept = JSON.parse(JSON.stringify(keeps));
    return [...(briefs ? ['brief'] : []), ...(asks ? ['request'] : [])];
  });
}
const UNREAD = { here: { conversation: here.conversation } };
const NONE_STARTED = { presence: { ...own, receiverEnded: false } };
const FIRST_ATTACHED = { presence: { ...own, receiverAttached: true, receiverEnded: false, receiver: 'r1' }, started: { task: 't1', runs: true } };
const FIRST_ENDED = { presence: { ...own, receiverEnded: true, receiver: 'r1' }, started: { task: 't1', runs: true } };
const SECOND_STARTED = { ...FIRST_ENDED, started: { task: 't2', runs: true } };
const TOLD_OF_THE_END = { ...FIRST_ENDED, started: { task: 't1', runs: false } };

test('REACH13 a look that cannot read its agy process repeats neither the brief nor a request, and neither does the next that can', () => {
  assert.deepEqual(toldInTurn(FIRST_ATTACHED, FIRST_ENDED, { ...FIRST_ENDED, ...UNREAD }, FIRST_ENDED), [['brief'], ['request'], [], []]);
  assert.deepEqual(toldInTurn(FIRST_ATTACHED, { ...FIRST_ATTACHED, ...UNREAD }, FIRST_ATTACHED), [['brief'], [], []]);
});

test('REACH13 a conversation whose agy process no look could read is told its member and asked for its receiver, once', () => {
  assert.deepEqual(toldInTurn({ ...NONE_STARTED, ...UNREAD }, { ...NONE_STARTED, ...UNREAD }), [['brief', 'request'], []]);
});

test('REACH9 a hook that asks for nothing keeps what it saw, so a receiver started since and about to attach is not asked for', () => {
  assert.deepEqual(toldInTurn(NONE_STARTED, FIRST_ATTACHED, SECOND_STARTED), [['brief', 'request'], [], []]);
  assert.deepEqual(toldInTurn(NONE_STARTED, { ...FIRST_ATTACHED, trigger: 'turn-end' }, SECOND_STARTED), [['brief', 'request'], [], []]);
});

test("REACH12 a model call repeats no request, whichever hook made it, and a turn's end asks once more for one a call left undone", () => {
  for (const trigger of ['turn-end', 'failed-turn-end']) {
    const end = { ...TOLD_OF_THE_END, trigger };
    assert.deepEqual(toldInTurn(FIRST_ATTACHED, end, TOLD_OF_THE_END), [['brief'], ['request'], []], `a call after ${trigger}`);
    assert.deepEqual(toldInTurn(FIRST_ATTACHED, FIRST_ENDED, end, end, TOLD_OF_THE_END), [['brief'], ['request'], ['request'], [], []], `${trigger} after a call`);
  }
});

test("REACH8 a turn's end that failed asks for a receiver again where the call that carried a turn's end's request failed, and once for that cause", () => {
  const end = { ...TOLD_OF_THE_END, trigger: 'turn-end' };
  const failed = { ...TOLD_OF_THE_END, trigger: 'failed-turn-end' };
  assert.deepEqual(toldInTurn(FIRST_ATTACHED, end, TOLD_OF_THE_END, failed, TOLD_OF_THE_END, failed, failed), [['brief'], ['request'], [], ['request'], [], [], []]);
  assert.deepEqual(toldInTurn(FIRST_ATTACHED, failed, end), [['brief'], ['request'], []], "a turn's end after it");
  assert.deepEqual(toldInTurn(FIRST_ATTACHED, end, failed, { ...failed, prompts: 2 }, { ...failed, prompts: 2 }), [['brief'], ['request'], ['request'], ['request'], []], 'prompted since');
});

test("REACH5 a receiver that attaches for another conversation of the process is no new cause, and one that attached for this one is, whoever the record is about by then", () => {
  const ofAnother = (receiver) => ({ presence: { ...presentFor('conversation-a'), receiver } });
  assert.deepEqual(toldInTurn(ofAnother('r1'), ofAnother('r2'), { ...ofAnother('r3'), trigger: 'turn-end' }, ofAnother('r1')), [['brief', 'request'], [], ['request'], []]);
  const itsOwnIsGone = { started: { task: 't1', runs: false } };
  assert.deepEqual(toldInTurn(ofAnother('r1'), { ...FIRST_ATTACHED, presence: { ...FIRST_ATTACHED.presence, receiver: 'r2' } }, { ...ofAnother('r1'), ...itsOwnIsGone }), [['brief', 'request'], [], ['request']]);
});

test("REACH9 a receiver started and about to attach is not asked for while another conversation of the process serves in between", () => {
  const theOthers = { presence: { ...presentFor('conversation-a'), receiver: 'r9' } };
  assert.deepEqual(toldInTurn(NONE_STARTED, FIRST_ATTACHED, { ...theOthers, started: FIRST_ATTACHED.started }, { ...theOthers, started: SECOND_STARTED.started }, SECOND_STARTED), [['brief', 'request'], [], [], [], []]);
});

test('REACH13 a conversation whose first look could not read its agy process is told its member and asked for its receiver once for that look and the ones that can', () => {
  assert.deepEqual(toldInTurn({ ...NONE_STARTED, ...UNREAD, trigger: 'session-start' }, NONE_STARTED, NONE_STARTED), [['brief', 'request'], [], []]);
});

test('REACH5 REACH11 a conversation taken up in another agy process is told its member and asked for its receiver anew, once', () => {
  const takenUp = { ...FIRST_ENDED, here: { ...here, harness: ANOTHER_PROCESS } };
  assert.deepEqual(toldInTurn(FIRST_ATTACHED, FIRST_ENDED, takenUp, takenUp), [['brief'], ['request'], ['brief', 'request'], []]);
  assert.deepEqual(toldInTurn(FIRST_ATTACHED, { ...TOLD_OF_THE_END, trigger: 'turn-end' }, { ...takenUp, trigger: 'turn-end' }), [['brief'], ['request'], ['request']], 'at an end alone');
});

test("a turn's end gives no brief, and leaves it to the next model call", () => {
  assert.deepEqual(toldInTurn({ ...FIRST_ATTACHED, trigger: 'turn-end' }, FIRST_ATTACHED), [[], ['brief']]);
});

test('A8 reachDecision on session-start returns start when absent or when presence belongs to another conversation of the same process (e.g. /new), and nothing when already present for this conversation or another process', () => {
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'session-start', now: at(null, 0), told: undefined, ...NOTHING_STARTED }), 'start', 'absent on new conversation');
  assert.equal(reachDecision({ presence: presentFor('conversation-a'), here, trigger: 'session-start', now: at('r1', 0), told: undefined, ...NOTHING_STARTED }), 'start', 'new conversation in same process (/new)');
  assert.equal(reachDecision({ presence: presentFor('conversation-b'), here, trigger: 'session-start', now: at('r2', 0), told: undefined, ...NOTHING_STARTED }), 'nothing', 'already present for this conversation');
  assert.equal(reachDecision({ presence: presentFor('conversation-a', ANOTHER_PROCESS), here, trigger: 'session-start', now: at('r1', 0), told: undefined, ...NOTHING_STARTED }), 'nothing', 'present for another process');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'session-start', now: at(null, 0), told: { 'session-start': at(null, 0) }, ...NOTHING_STARTED }), 'nothing', 'already told for this receiver and prompt count');
});

test('A8 reachDecision on first-model-call returns start on resume when absent and nothing when a receiver is already present for this conversation', () => {
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'first-model-call', now: at(null, 1), told: undefined, ...NOTHING_STARTED }), 'start', 'resumed conversation with no receiver');
  assert.equal(reachDecision({ presence: presentFor('conversation-a'), here, trigger: 'first-model-call', now: at('r1', 1), told: undefined, ...NOTHING_STARTED }), 'start', 'same process, receiver serves old conversation');
  assert.equal(reachDecision({ presence: presentFor('conversation-b'), here, trigger: 'first-model-call', now: at('r2', 1), told: undefined, ...NOTHING_STARTED }), 'nothing', 'typed turn with receiver present never tells');
  assert.equal(reachDecision({ presence: presentFor('conversation-a', ANOTHER_PROCESS), here, trigger: 'first-model-call', now: at('r1', 1), told: undefined, ...NOTHING_STARTED }), 'nothing', 'present for another process');
});

test('A8 reachDecision on turn-end tells the agent where the turn left its conversation without a receiver, and once for the same armed receiver and prompt count', () => {
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at(null, 1), told: undefined, ...NOTHING_STARTED }), 'start');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at(null, 1), told: { 'turn-end': at(null, 1) }, ...NOTHING_STARTED }), 'nothing');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at('r1', 1), told: { 'turn-end': at('r1', 1) }, ...NOTHING_STARTED }), 'nothing');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at('r1', 1), told: { 'turn-end': at(null, 1) }, ...NOTHING_STARTED }), 'start', 'the receiver it was told to start has armed and ended');
  assert.equal(reachDecision({ presence: presentFor('conversation-b'), here, trigger: 'turn-end', now: at('r2', 1), told: undefined, ...NOTHING_STARTED }), 'nothing');
});

test('REACH5 A8 reachDecision returns start again when a new receiver was armed or prompts increased, and not otherwise', () => {
  for (const trigger of TRIGGERS) {
    assert.equal(reachDecision({ presence: ABSENT, here, trigger, now: at('r2', 1), told: { [trigger]: at('r1', 1) }, ...NOTHING_STARTED }), 'start', `${trigger}: new armed receiver`);
    assert.equal(reachDecision({ presence: ABSENT, here, trigger, now: at('r1', 2), told: { [trigger]: at('r1', 1) }, ...NOTHING_STARTED }), 'start', `${trigger}: higher prompt count`);
    assert.equal(reachDecision({ presence: ABSENT, here, trigger, now: at('r1', 1), told: { [trigger]: at('r1', 2) }, ...NOTHING_STARTED }), 'nothing', `${trigger}: prompts not higher`);
  }
});

test("REACH4 A25 a conversation whose receiver runs is told to start none at any trigger, whichever conversation the member's record is about, present or not, and is told where agy says its receiver ended", () => {
  for (const trigger of TRIGGERS) {
    for (const last of [undefined, at('r1', 1)]) {
      const answered = (presence, runs) => reachDecision({ presence, here, trigger, now: at('r2', 2), told: { [trigger]: last }, seen: OF_THE_ONE_STARTED_LAST, runs });
      for (const presence of [presentFor('conversation-a'), { ...presentFor('conversation-a'), receiverAttached: false, receiverEnded: true }, absentFor('conversation-a'), absentFor('conversation-b'), ABSENT]) {
        assert.deepEqual([answered(presence, true), answered(presence, false)], ['nothing', 'start'], `${trigger}, ${JSON.stringify({ presence, last })}`);
      }
    }
  }
});

test('A25 a conversation becomes the newest of its process as it starts and as its user types into it, and not by a turn that a background command\'s end began or by the end of any turn', () => {
  const becoming = (trigger) => [true, false].map((begunByAPrompt) => countsAsPrompted({ trigger, begunByAPrompt }));
  assert.deepEqual(TRIGGERS.map(becoming), [[true, true], [true, false], [false, false], [false, false], [false, false]]);
});

test('A8 reachDecision refuses an unknown trigger as a bad invocation', () => {
  for (const trigger of ['unknown', 'stop', '', undefined, 'toString']) {
    assert.throws(
      () => reachDecision({ presence: ABSENT, here, trigger, now: at(null, 0), told: undefined, ...NOTHING_STARTED }),
      (error) => error instanceof BoardRefusal && error.code === 'bad-invocation',
      String(trigger),
    );
  }
});

test('ATTACH3 reachNow uses attached when another conversation holds the member record, unlocking isAnotherCause after a failed call when that receiver ends without a message', () => {
  const ofB = { presence: { ...presentFor('conversation-a'), receiver: 'r9' } };
  // Conversation B (here) had r1 attached, its call failed, and failed-turn-end asked for a receiver.
  // Replacement r2 attached (recorded in attached='r2'), then conversation-a took the member record (r9) before any hook of B ran.
  // Then r2 ended with no message (runs: false, prompts unchanged).
  assert.deepEqual(
    toldInTurn(
      FIRST_ATTACHED,
      { ...FIRST_ENDED, trigger: 'failed-turn-end' },
      { ...ofB, trigger: 'failed-turn-end', started: { task: 't2', runs: false }, attached: 'r2' },
    ),
    [['brief'], ['request'], ['request']],
  );
});

test('ATTACH3 reachNow prefers a fresh presence.receiver for this conversation over a stale attached id, and falls back to before.armed when attached is undefined', () => {
  const fresh = { ...FIRST_ATTACHED, presence: { ...FIRST_ATTACHED.presence, receiver: 'r2' }, attached: 'r1' };
  const afterFresh = reachNow(undefined, { trigger: 'later-model-call', here, started: FIRST_ATTACHED.started, prompts: 1, ...fresh });
  assert.equal(afterFresh.keeps.seen.armed, 'r2');

  const ofAnother = { presence: { ...presentFor('conversation-a'), receiver: 'r9' } };
  const fallback = reachNow(afterFresh.keeps, { trigger: 'later-model-call', here, started: FIRST_ATTACHED.started, prompts: 1, ...ofAnother, attached: undefined });
  assert.equal(fallback.keeps.seen.armed, 'r2');
});

test('ATTACH3 reachNow with attached keeps lastReceiver as runs while a newly started task has not yet attached, and transitions to ended-untold once it attaches and ends', () => {
  const beforeAttach = { ...SECOND_STARTED, attached: 'r1' };
  const afterAttachAndEnd = { ...SECOND_STARTED, presence: { ...own, receiverEnded: true, receiver: 'r2' }, attached: 'r2' };
  assert.deepEqual(
    toldInTurn(NONE_STARTED, { ...FIRST_ATTACHED, attached: 'r1' }, beforeAttach, afterAttachAndEnd),
    [['brief', 'request'], [], [], ['request']],
  );
});
