import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { afterPiEvent, afterReleased, afterWakeSent, atSessionStart, KEPT_ENTRY, NOTHING_SENT } from '../src/pi/taken-back.mjs';
import { frameFor, messageSaying } from './support/values/receiver/walked.mjs';

const wake = messageSaying('a wake pi may take back');
const other = messageSaying('another wake');
const idOf = (message) => message.id.toString();

/** pi's events in a turn, each as `afterPiEvent` is given it, `pending` saying whether pi's queue holds a message at the turn's end. */
const userPrompt = (text = 'the user types') => [{ name: 'input', event: { source: 'interactive', text } }, entered(text)];
const wakeStarts = (message) => [{ name: 'input', event: { source: 'extension', text: frameFor(message) } }, entered(frameFor(message))];
const entered = (content) => ({ name: 'message_start', event: { message: { role: 'user', content } } });
const answered = (stopReason = 'stop') => ({ name: 'message_end', event: { message: { role: 'assistant', stopReason } } });
const settled = (pending = false) => ({ name: 'agent_settled', event: {}, pending });

/** What the extension learns besides pi's events: board-state released `ids`, or a receiver's wake carrying them was sent. */
const released = (...messages) => ({ released: messages.map(idOf) });
const sentAgain = (...messages) => ({ sent: messages.map(idOf) });
const learnt = (state, event) => (event.released !== undefined ? afterReleased(state, event.released) : { state: afterWakeSent(state, event.sent) });

/** The ids to hand again at each turn's end, as the extension is given pi's `events` after sending `sent` at the start. */
function handedAgainAt(events, sent = [wake]) {
  let state = afterWakeSent(NOTHING_SENT, sent.map(idOf));
  const handAgain = [];
  for (const event of events) {
    const after = event.name === undefined ? learnt(state, event) : afterPiEvent(state, event);
    state = after.state;
    if (event.name === 'agent_settled') handAgain.push(after.handAgain);
  }
  return handAgain;
}

test("a wake Escape took back is handed again once the user's next turn ends answered, and not at the end of the aborted turn", () => {
  assert.deepEqual(handedAgainAt([answered('aborted'), settled(), ...userPrompt(), answered(), settled()]), [[], [idOf(wake)]]);
});

test("a turn a wake started does not count as the user's next turn, so a wake taken back waits for the user's", () => {
  const events = [answered('aborted'), settled(), ...wakeStarts(other), answered(), settled(), ...userPrompt(), answered(), settled()];
  assert.deepEqual(handedAgainAt(events), [[], [], [idOf(wake)]]);
});

test("a user's turn that ends aborted hands nothing again, and the user's next answered turn does", () => {
  const events = [answered('aborted'), settled(), ...userPrompt(), answered('aborted'), settled(), ...userPrompt('again'), answered(), settled()];
  assert.deepEqual(handedAgainAt(events), [[], [], [idOf(wake)]]);
});

test('a wake the user sent from the editor, alone or with words of their own, is not handed again', () => {
  const sentWithTheirWords = [{ name: 'input', event: { source: 'interactive' } }, entered(`${frameFor(wake)}\n\nand my words`)];
  assert.deepEqual(handedAgainAt([answered('aborted'), settled(), ...sentWithTheirWords, answered(), settled()]), [[], []]);
});

test('a wake that entered the conversation before its turn was aborted is not handed again, as the next answered request reads it', () => {
  assert.deepEqual(handedAgainAt([entered(frameFor(wake)), answered('aborted'), settled(), ...userPrompt(), answered(), settled()]), [[], []]);
});

test("a wake still in pi's queue as a turn ends is not taken back at that end, so the user's next turn does not hand it again", () => {
  assert.deepEqual(handedAgainAt([answered(), settled(true), ...userPrompt(), answered(), settled()]), [[], []]);
});

test("a wake taken back during the user's own turn waits for the user's next turn", () => {
  const events = [...userPrompt(), answered(), settled(), ...userPrompt('next'), answered(), settled()];
  assert.deepEqual(handedAgainAt(events), [[], [idOf(wake)]]);
});

test("a wake whose release board-state answered is not asked for again at the user's later turns", () => {
  const events = [answered('aborted'), settled(), ...userPrompt(), answered(), settled(), released(wake), ...userPrompt('later'), answered(), settled()];
  assert.deepEqual(handedAgainAt(events), [[], [idOf(wake)], []]);
});

test("a wake whose release was not answered is asked for again at each later turn of the user's that ends answered", () => {
  const events = [answered('aborted'), settled(), ...userPrompt(), answered(), settled(), ...wakeStarts(other), answered(), settled(), ...userPrompt('later'), answered(), settled()];
  assert.deepEqual(handedAgainAt(events), [[], [idOf(wake)], [], [idOf(wake)]]);
});

test('a wake whose hand-over is on its way into the conversation, sent again and not yet entered, is not asked for again', () => {
  const events = [answered('aborted'), settled(), ...userPrompt(), answered(), settled(), sentAgain(wake), ...userPrompt('later'), answered(), settled()];
  assert.deepEqual(handedAgainAt(events), [[], [idOf(wake)], []]);
});

test('a release answered after the wake was taken back anew leaves it taken back, as only an entry into the conversation or an answer to an ask made after the new taking drops it', () => {
  const events = [answered('aborted'), settled(), ...userPrompt(), answered(), settled(), sentAgain(wake), answered('aborted'), settled(), released(wake), ...userPrompt('later'), answered(), settled()];
  assert.deepEqual(handedAgainAt(events), [[], [idOf(wake)], [], [idOf(wake)]]);
});

test('a release that names a wake no longer taken back changes nothing', () => {
  const state = afterWakeSent(NOTHING_SENT, [idOf(wake)]);
  assert.deepEqual(afterReleased(state, [idOf(other)]), { state });
});

test('an event the rule does not read leaves the state as it was and hands nothing again', () => {
  const state = afterWakeSent(NOTHING_SENT, [idOf(wake)]);
  assert.deepEqual(afterPiEvent(state, { name: 'turn_start', event: {} }), { state, handAgain: [] });
});

const keptEntry = (takenBack) => ({ type: 'custom', customType: KEPT_ENTRY, data: { takenBack } });

test('the ids taken back are given to be kept with the session each time they change, and not otherwise', () => {
  const sent = afterWakeSent(NOTHING_SENT, [idOf(wake)]);
  const abortedEnd = afterPiEvent(afterPiEvent(sent, answered('aborted')).state, settled());
  assert.deepEqual(abortedEnd.keep, [idOf(wake)]);
  assert.equal(afterPiEvent(abortedEnd.state, { name: 'turn_start', event: {} }).keep, undefined);
  const handed = [...userPrompt(), answered(), settled()].reduce((at, event) => afterPiEvent(at.state, event), abortedEnd);
  assert.deepEqual([handed.handAgain, handed.keep], [[idOf(wake)], undefined], 'asking for a release keeps the ids until it is answered');
  assert.deepEqual(afterReleased(handed.state, [idOf(wake)]).keep, []);
});

test("a reload, which keeps the run, takes up the latest ids the session's entries keep, so the user's next turn hands them again", () => {
  const entries = [keptEntry([idOf(other)]), { type: 'message' }, keptEntry([idOf(wake)])];
  let { state } = afterPiEvent(afterWakeSent(NOTHING_SENT, [idOf(other)]), { name: 'session_start', event: { reason: 'reload' }, entries: () => entries });
  let handAgain;
  for (const event of [...userPrompt(), answered(), settled()]) ({ state, handAgain } = afterPiEvent(state, event));
  assert.deepEqual(handAgain, [idOf(wake)]);
});

for (const reason of ['startup', 'new', 'resume', 'fork']) {
  test(`a session start for ${reason}, which starts a new run, takes up nothing the entries keep`, () => {
    assert.deepEqual(atSessionStart(reason, [keptEntry([idOf(wake)])]), NOTHING_SENT);
  });
}

test('a reload whose entries keep nothing, or keep something of another shape, takes up nothing', () => {
  for (const entries of [[], [{ type: 'custom', customType: 'another-extension', data: { takenBack: [idOf(wake)] } }], [keptEntry('not a list')]]) {
    assert.deepEqual([...atSessionStart('reload', entries).takenBack], []);
  }
});
