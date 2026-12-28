import { countsAsPrompted, reachDecision } from '../../../src/agy/reach-decision.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { applyBaseline, applyLayer } from '../../../src/member-events.mjs';
import { armedReceiverOf } from '../../../src/member-record.mjs';
import { presenceOf, servedUntil, stateOf } from '../../../src/member-state.mjs';
import { isSameProcess } from '../../../src/process-identity.mjs';
import { HARNESS_ROWS } from '../../../src/receiver/harness-rows.mjs';
import { ASKS, receiverWalk, STANDING_BY_MS } from '../../../src/receiver/receiver-walk.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { conversationsUnder, EMPTY_WAKE_RECORD, handedTo, lastWakeOf, withRunStarted, withWake } from '../../../src/wake-record.mjs';
import { builder, critic, HARNESS, SINCE_EPOCH } from './receiver/walked.mjs';

const LEASES = Object.freeze({ presence: 6_000, interval: 1_000, harnessEnd: 1_000 });
/** Longer than any turn here. */
const TURN_LEASE_MS = 9_000;
/** How long agy takes from one step of a turn to the next. */
const STEP_MS = 300;
/** How long agy takes from a background command's end to the turn it begins, longer than a receiver standing by waits between looks. */
const NOTICE_MS = 700;
/** How long the model takes to answer, longer than the interval between two wakes. */
const MODEL_MS = 1_800;

/** Long enough for a post to be handed over and the turn it begins, with its receiver's arming, to end. */
export const A_TURN_MS = 5_000;

/** Longer than a presence lease and shorter than a turn's. */
export const LONGER_THAN_A_LEASE_MS = 8_000;

/**
 * How a simulated agy answers what goes on in a conversation, the presence and turn leases of its board, and how long after a conversation
 * has left another serves in its place at the latest: with agy's word that is long before
 * a turn lease has passed, and with none it is after one.
 */
export const BY_AGYS_WORD = Object.freeze({ agyOffersItsWord: true, presence: LEASES.presence, turnLease: 20_000, settledMs: LEASES.presence + 2 * STANDING_BY_MS });
export const WITHOUT_ITS_WORD = Object.freeze({ agyOffersItsWord: false, presence: LEASES.presence, turnLease: TURN_LEASE_MS, settledMs: TURN_LEASE_MS + LEASES.presence + 2 * STANDING_BY_MS });
/** With agy's word, on a board that keeps the default leases, whose thirds are several looks long. */
export const AT_THE_DEFAULT_LEASES = Object.freeze({ agyOffersItsWord: true, presence: 30_000, turnLease: 600_000 });

/**
 * One agy process on a board, on a clock of its own: each conversation's receivers run the real walk (`receiverWalk`),
 * its hooks take the real decisions (`countsAsPrompted`, `reachDecision`), and the member's record, its wake record and the
 * messages are kept by the board's own rules. What is modelled is agy: a turn asks the hooks as it begins and as it ends,
 * its agent starts a receiver where it is told to, and reads what the turn showed it a step later; a background command's
 * end begins a turn in the conversation that started it; an aborted turn runs no further hook; and a dismissed or deleted
 * conversation goes with its receivers, which record nothing.
 *
 * `handed` lists each hand-over, `{ id, to, whileHeldBy, pastTheLastPrompted? }`, `whileHeldBy` naming the conversations handed the message before that may
 * still read it, as they are there and the turn it began was not aborted, and `pastTheLastPrompted` the conversation last prompted of those there
 * where another was handed the message though that one's receiver ran, or had ended to begin a turn that was not aborted, and had time to look since its prompt, and `turns` each turn begun, `{ in, by }`, `by` being `prompt`,
 * `message`, `task` for the end of a background command of the agent's own, or, for a receiver's end that handed nothing
 * over, why it ended.
 */
export function agyProcess({ agyOffersItsWord, presence: presenceLease, turnLease }) {
  let now = SINCE_EPOCH;
  let record;
  let wakes = EMPTY_WAKE_RECORD;
  /** The agy process that runs, which another takes the place of where agy is killed and started again. */
  let agy = HARNESS;
  let ids = 0;
  const messages = [];
  const conversations = [];
  const receivers = new Set();
  const planned = [];
  const [handed, turns] = [[], []];

  const later = (ms, run) => { planned.push({ at: now + ms, run }); };
  const read = () => new Set(messages.filter(({ readBy }) => readBy !== undefined).map(({ message }) => message.id.toString()));
  const reading = () => ({ now, harnessLives: record === undefined || isSameProcess(record.harness, agy) ? 'alive' : 'gone' });
  const presence = () => ({
    present: presenceOf(record, reading()).present, receiver: armedReceiverOf(record), session: record?.session, harness: record?.harness,
    servedUntil: servedUntil(record),
  });
  const waitingFor = ({ session, holder, except = [] }) => {
    const passed = new Set([...handedTo(wakes, session, holder), ...read(), ...except.map(String)]);
    return messages.filter(({ message }) => !passed.has(message.id.toString())).map(({ message }) => message);
  };

  /** What agy's folders and list say of a conversation: one of a `/btw` is in no list. */
  const saysOf = ({ session, ofItsTurn }) => {
    const { gone, listed, turn } = conversations.find((each) => each.session.toString() === session);
    if (gone) return 'gone';
    if (!ofItsTurn || !listed) return undefined;
    return turn === undefined ? 'idle' : 'running';
  };

  const answers = {
    [ASKS.process]: () => ({ stopped: false, sessionEnded: false }),
    [ASKS.time]: () => now,
    [ASKS.harnessProcess]: () => agy,
    [ASKS.armed]: () => armedReceiverOf(record),
    [ASKS.presence]: presence,
    [ASKS.record]: ({ event }) => { record = applyBaseline(record, event) ?? record; },
    [ASKS.startRun]: (run) => { wakes = withRunStarted(wakes, run, read()); },
    [ASKS.conversations]: ({ holder }) => conversationsUnder(wakes, holder),
    [ASKS.says]: agyOffersItsWord ? saysOf : () => undefined,
    [ASKS.lastWake]: () => lastWakeOf(wakes),
    [ASKS.count]: (run) => waitingFor(run).length,
    [ASKS.commit]: (wake) => {
      const committed = withWake(wakes, wake, read());
      wakes = committed ?? wakes;
      return committed !== undefined;
    },
    [ASKS.facts]: ({ id }) => ({ delivered: 'then', ...(read().has(id.toString()) ? { read: 'later' } : {}) }),
    [ASKS.serving]: () => {},
    [ASKS.keptReads]: () => {},
  };

  /** Runs a receiver's walk on from `answer` until it waits or ends. */
  function run(receiver, answer) {
    if (!receivers.has(receiver)) return;
    let { value: ask, done } = receiver.walk.next(answer);
    while (!done) {
      if (ask.ask === ASKS.wait) return later(ask.ms, () => run(receiver));
      const answered = ask.ask === ASKS.next ? waitingFor(ask)[0] : answers[ask.ask](ask);
      const { ask: kind, timeout: waits } = ask;
      if (kind === ASKS.next && answered === undefined && waits > 0) return later(waits, () => run(receiver, waitingFor(ask)[0]));
      ({ value: ask, done } = receiver.walk.next(answered));
    }
    receivers.delete(receiver);
    const { handedOver, ended } = ask;
    for (const id of handedOver) {
      const others = handed.filter((before) => before.id === id && !conversations.find(({ name }) => name === before.to).neverReads.has(id));
      const last = conversationsUnder(wakes, agy).prompted.map((prompted) => conversations.find(({ session }) => session.toString() === prompted)).findLast(({ gone }) => !gone);
      const passedBy = last !== undefined && last !== receiver.of && last.lastStarted !== undefined && now > last.promptedAt + STANDING_BY_MS;
      handed.push({ id, to: receiver.of.name, whileHeldBy: others.map(({ to }) => to), ...(passedBy ? { pastTheLastPrompted: last.name } : {}) });
    }
    return later(NOTICE_MS, () => begins(receiver.of, handedOver.length > 0 ? 'message' : ended, handedOver));
  }

  function startsReceiver(conversation) {
    ids += 1;
    const receiver = BoardId.parse(`01JDQ0000000000000000R${String(ids).padStart(4, '0')}`);
    const walk = receiverWalk({ member: critic, harness: HARNESS_ROWS.agy, session: conversation.session, runStart: { keptForItsHolder: true }, interval: LEASES.interval, presence: presenceLease, turnLease, harnessEnd: LEASES.harnessEnd, receiver });
    const started = { of: conversation, walk };
    receivers.add(started);
    conversation.lastStarted = started;
    run(started);
  }

  /** Whether a hook of the conversation tells its agent to start a receiver, by what the transcript shows by then. */
  function told(conversation, trigger, { endShown }) {
    const last = conversation.told[trigger === 'turn-end' ? 'stop' : 'start'];
    const state = { armed: armedReceiverOf(record)?.toString() ?? null, prompts: conversation.prompts, runKey: String(agy.pid) };
    const receiverRuns = conversation.lastStarted !== undefined && (receivers.has(conversation.lastStarted) || !endShown);
    const here = { conversation: conversation.session.toString(), harness: agy };
    if (reachDecision({ presence: presence(), here, trigger, now: state, last, receiverRuns }) === 'nothing') return false;
    conversation.told[trigger === 'turn-end' ? 'stop' : 'start'] = state;
    return true;
  }

  const layer = (conversation, kind) => { record = applyLayer(record, { kind, session: conversation.session, at: now, turnLease, harness: agy }); };

  /** Begins a turn, or, where one runs, has it begin once that ends. */
  function begins(conversation, by, shown = [], modelMs = MODEL_MS) {
    if (conversation.gone) return;
    if (conversation.turn !== undefined) { conversation.waiting.push([by, shown, modelMs]); return; }
    turns.push({ in: conversation.name, by });
    const turn = { shown };
    conversation.turn = turn;
    const step = (ms, next) => later(ms, () => { if (conversation.turn === turn) next(); });
    if (by === 'prompt') Object.assign(conversation, { prompts: conversation.prompts + 1, promptedAt: now });
    const triggers = conversation.told.start === undefined && conversation.firesStart ? ['session-start', 'first-model-call'] : ['first-model-call'];
    const tells = triggers.map((trigger) => {
      const claims = conversation.claims && countsAsPrompted({ trigger, begunByAPrompt: by === 'prompt' });
      if (claims) conversation.recordedAt = now;
      if (claims) wakes = withRunStarted(wakes, { session: conversation.session, holder: agy, keptForItsHolder: true, prompted: true }, read());
      return told(conversation, trigger, { endShown: by === 'prompt' });
    });
    layer(conversation, 'turn-started');
    const ends = () => {
      layer(conversation, 'turn-ended');
      if (told(conversation, 'turn-end', { endShown: true })) {
        step(STEP_MS, () => { startsReceiver(conversation); step(STEP_MS, ends); });
        return;
      }
      conversation.turn = undefined;
      const next = conversation.waiting.shift();
      if (next !== undefined) begins(conversation, ...next);
    };
    step(modelMs, () => {
      for (const { message } of messages.filter(({ message: { id } }) => shown.includes(id.toString()))) messages.find((each) => each.message === message).readBy = conversation.name;
      conversation.prompts += shown.length;
      layer(conversation, 'in-turn');
      if (tells.includes(true)) startsReceiver(conversation);
      step(STEP_MS, ends);
    });
  }

  /** Ends the conversation's turn with no hook; what it was handed and has not read by then it never reads. */
  function stops(conversation) {
    conversation.neverReads = new Set(handed.filter(({ id, to }) => to === conversation.name && !read().has(id)).map(({ id }) => id));
    Object.assign(conversation, { turn: undefined, waiting: [], lastStarted: receivers.has(conversation.lastStarted) ? conversation.lastStarted : undefined });
  }

  const named = (name) => conversations.find((each) => each.name === name);
  return {
    handed,
    turns,
    /** Types the first prompt of a new conversation; `firesStart` is false for `/btw` and `/fork`, of which agy runs no `SessionStart`, `claims` where the board does not take that it was prompted, and `listed` for `/btw`, which agy's list does not hold. */
    opens: (name, { firesStart = true, claims = true, listed = true } = {}) => {
      const conversation = { name, session: SessionId.parse(`conversation-${name}`), firesStart, claims, listed, prompts: 0, told: {}, waiting: [], neverReads: new Set(), gone: false };
      conversations.push(conversation);
      begins(conversation, 'prompt');
    },
    /** Types a prompt in the conversation, which its model takes `modelMs` to answer. */
    prompts: (name, { modelMs } = {}) => begins(named(name), 'prompt', [], modelMs),
    /** A background command of the agent's own ends in the conversation. */
    taskEnds: (name) => begins(named(name), 'task'),
    /** Escape: the turn runs no further, and no hook says so. */
    aborts: (name) => stops(named(name)),
    /** The conversation goes, dismissed or deleted, its receivers killed with it. */
    goes: (name) => {
      stops(named(name));
      named(name).gone = true;
      for (const receiver of [...receivers].filter(({ of }) => of.name === name)) receivers.delete(receiver);
    },
    /** agy is killed, its receivers with it, and started again to take the conversation up, which its user then prompts. */
    restartsWith: (name) => {
      agy = { ...agy, pid: agy.pid + 1 };
      receivers.clear();
      conversations.forEach(stops);
      for (const each of conversations) Object.assign(each, { gone: each.name !== name, told: {}, lastStarted: undefined, firesStart: false });
      begins(named(name), 'prompt');
    },
    posts: () => {
      const id = BoardId.parse(`01JDQ0000000000000000P${String(messages.length).padStart(4, '0')}`);
      const message = { id, from: builder, thread: id, text: 'posted', verifiedBy: 'credential' };
      messages.push({ message });
      return id.toString();
    },
    passes: (ms) => {
      const until = now + ms;
      for (;;) {
        const [next] = planned.filter(({ at }) => at <= until).sort((one, other) => one.at - other.at);
        if (next === undefined) break;
        planned.splice(planned.indexOf(next), 1);
        now = Math.max(now, next.at);
        next.run();
      }
      now = until;
    },
    open: () => conversations.filter(({ gone }) => !gone).map(({ name }) => name),
    /** The conversation last recorded as prompted among those whose receiver runs. */
    lastPromptedToServe: () => [...receivers].map(({ of }) => of).sort((one, other) => (other.recordedAt ?? 0) - (one.recordedAt ?? 0))[0]?.name,
    withReceivers: () => [...receivers].map(({ of }) => of.name),
    /** The messages no conversation has read and none that is there may still read, as the turn that showed them was aborted there. */
    lost: () => messages.filter(({ message, readBy }) => readBy === undefined && !handed.some(({ id, to }) => id === message.id.toString() && !named(to).gone)).map(({ message }) => message.id.toString()),
    isRead: (id) => messages.some(({ message, readBy }) => message.id.toString() === id && readBy !== undefined),
    /** What the board tells of the member: its state, and the conversation that state is about. */
    member: () => ({ state: stateOf(record, reading()).state, of: conversations.find(({ session }) => session.toString() === record?.session)?.name }),
  };
}
