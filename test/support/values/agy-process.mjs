import { countsAsPrompted, reachNow } from '../../../src/agy/reach-decision.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { applyBaseline, applyLayer } from '../../../src/member-events.mjs';
import { armedReceiverOf } from '../../../src/member-record.mjs';
import { ownPresenceOf, stateOf } from '../../../src/member-state.mjs';
import { isSameProcess } from '../../../src/process-identity.mjs';
import { HARNESS_ROWS } from '../../../src/receiver/harness-rows.mjs';
import { ASKS, receiverWalk, STANDING_BY_MS } from '../../../src/receiver/receiver-walk.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { conversationsUnder, EMPTY_WAKE_RECORD, handedTo, lastWakeOf, withRunStarted, withWake } from '../../../src/wake-record.mjs';
import { builder, critic, HARNESS, SINCE_EPOCH } from './receiver/walked.mjs';

const LEASES = Object.freeze({ presence: 6_000, interval: 1_000, harnessEnd: 1_000 });
/** Longer than any stretch of a turn between two of its events, each of which renews the turn's lease. */
const TURN_LEASE_MS = 14_000;
/** How long agy takes from one step of a turn to the next. */
const STEP_MS = 300;
/** How long agy takes from a background command's end to the turn it begins, longer than a receiver standing by waits between looks. */
const NOTICE_MS = 700;
/** How long agy takes from a background command's end to its notice, which a turn that runs then takes in. */
const NOTICED_MS = 100;
/** How long a hook before a model call runs on once it has looked at the board. A notice that comes meanwhile is shown by the call the hook asked nothing at. */
const HOOK_MS = 300;
/** The same for a hook a message is posted in, long enough for a receiver that waits to hand it over. */
const HOOK_WITH_A_POST_MS = 1_200;
/** How long the model takes to answer a call, from its hooks' look on, longer than the interval between two wakes. */
const MODEL_MS = 1_800;
/** How often agy lets a turn's end send the agent back in one turn. */
const SEND_BACKS_IN_A_TURN = 10;

/** Long enough for a post to be handed over and the turn it begins, with its receiver's arming, to end. */
export const A_TURN_MS = 6_000;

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
 * its hooks take the real decisions (`countsAsPrompted`, `reachNow`), and the member's record, its wake record and the
 * messages are kept by the board's own rules. What is modelled is agy and its agent.
 *
 * **A turn is a run of model calls.** Each call asks the hooks, takes in every notice of a background command's end that came before it, which
 * puts that end in the transcript, and then answers, which reads the messages it showed. The agent starts a receiver for each request
 * a call carries, and answers a message with a command. A call whose agent ran a tool is followed by another, and so is one a notice came during. The
 * turn's end asks the hooks too: one that sends back is followed by a call of the same turn that carries its request, until agy
 * has let it do so ten times. A notice that comes while no turn runs begins one. A call that fails reads nothing and ends its turn; where that end does not
 * send back, agy holds the notices that have come until the user types. The end of a turn is one moment here, so no receiver ends
 * between its hook's look and the end itself.
 *
 * An aborted turn runs no further hook, and a dismissed or deleted conversation goes with its receivers, which record nothing.
 *
 * `handed` lists each hand-over, `{ id, to, whileHeldBy, pastTheLastPrompted? }`, `whileHeldBy` naming the conversations handed the message before that may
 * still read it, as they are there and the turn it began was not aborted, and `pastTheLastPrompted` the conversation last prompted of those there
 * where another was handed the message though that one's receiver ran, or had ended to begin a turn that was not aborted, and had time to look since its prompt. `turns`
 * lists what began each turn or came into one that ran, `{ in, by }`, `by` being `prompt`,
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
  const [handed, turns, begun, requested] = [[], [], [], []];
  let postsInTheNextHook = false;

  const later = (ms, run) => { planned.push({ at: now + ms, run }); };
  const read = () => new Set(messages.filter(({ readBy }) => readBy !== undefined).map(({ message }) => message.id.toString()));
  const reading = () => ({ now, harnessLives: record === undefined || isSameProcess(record.harness, agy) ? 'alive' : 'gone' });
  const presence = () => ownPresenceOf(record, reading());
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
    [ASKS.process]: (_ask, receiver) => ({ stopped: receiver.stopped, sessionEnded: false }),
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
    [ASKS.attached]: ({ receiver: id }, receiver) => { receiver.of.attached = id.toString(); },
    [ASKS.keptReads]: () => {},
  };

  /** Runs a receiver's walk on from `answer` until it waits or ends. */
  function run(receiver, answer) {
    if (!receivers.has(receiver)) return;
    let { value: ask, done } = receiver.walk.next(answer);
    while (!done) {
      if (ask.ask === ASKS.wait) return later(ask.ms, () => run(receiver));
      const answered = ask.ask === ASKS.next ? waitingFor(ask)[0] : answers[ask.ask](ask, receiver);
      const { ask: kind, timeout: waits } = ask;
      if (kind === ASKS.next && answered === undefined && waits > 0) return later(waits, () => run(receiver, waitingFor(ask)[0]));
      ({ value: ask, done } = receiver.walk.next(answered));
    }
    receivers.delete(receiver);
    const { handedOver, ended } = ask;
    for (const id of handedOver) {
      const others = handed.filter((before) => before.id === id && !conversations.find(({ name }) => name === before.to).neverReads.has(id));
      const last = conversationsUnder(wakes, agy).prompted.map((prompted) => conversations.find(({ session }) => session.toString() === prompted)).findLast(({ gone }) => !gone);
      const passedBy = last !== undefined && last !== receiver.of && last.lastStarted !== last.stoppedWithout && now > last.promptedAt + STANDING_BY_MS;
      handed.push({ id, to: receiver.of.name, whileHeldBy: others.map(({ to }) => to), ...(passedBy ? { pastTheLastPrompted: last.name } : {}) });
    }
    return notices(receiver.of, { by: handedOver.length > 0 ? 'message' : ended, ids: handedOver, of: receiver });
  }

  /** Has the notice of a background command's end come to its conversation, unless its agy process ends first. */
  function notices(conversation, notice) {
    const under = agy;
    const inThatProcess = (ms, next) => later(ms, () => { if (agy === under && !conversation.gone) next(); });
    inThatProcess(NOTICED_MS, () => {
      conversation.notices.push(notice);
      if (conversation.turn !== undefined) turns.push({ in: conversation.name, by: notice.by });
      else inThatProcess(NOTICE_MS - NOTICED_MS, () => beginsByANotice(conversation));
    });
  }

  function beginsByANotice(conversation) {
    if (conversation.turn === undefined && conversation.notices.length > 0) begins(conversation, conversation.notices[0].by);
  }

  function startsReceiver(conversation) {
    ids += 1;
    const receiver = BoardId.parse(`01JDQ0000000000000000R${String(ids).padStart(4, '0')}`);
    const walk = receiverWalk({ member: critic, harness: HARNESS_ROWS.agy, session: conversation.session, runStart: { keptForItsHolder: true }, interval: LEASES.interval, presence: presenceLease, turnLease, harnessEnd: LEASES.harnessEnd, receiver });
    const started = { of: conversation, walk, task: `task-${ids}`, endTold: false, stopped: false };
    receivers.add(started);
    conversation.lastStarted = started;
    run(started);
  }

  /** Whether a hook of the conversation asks its agent to start a receiver. */
  function asks(conversation, trigger) {
    const { lastStarted, prompts, attached } = conversation;
    const started = lastStarted && { task: lastStarted.task, runs: !lastStarted.endTold };
    const here = { conversation: conversation.session.toString(), harness: agy };
    const told = reachNow(conversation.kept, { trigger, presence: presence(), here, started, prompts, attached });
    conversation.kept = told.keeps;
    return told.asks;
  }

  const layer = (conversation, kind) => { record = applyLayer(record, { kind, session: conversation.session, at: now, turnLease, harness: agy }); };

  /** Begins a turn, or, where one runs, has the prompt begin one once that ends. */
  function begins(conversation, by, modelMs = MODEL_MS) {
    if (conversation.gone) return;
    if (conversation.turn !== undefined) { conversation.typed.push(modelMs); return; }
    turns.push({ in: conversation.name, by });
    const turn = { sentBack: 0 };
    begun.push(turn);
    conversation.turn = turn;
    if (by === 'prompt') {
      Object.assign(conversation, { prompts: conversation.prompts + 1, promptedAt: now });
      conversation.notices.push(...conversation.held.splice(0));
    }
    const triggers = conversation.firesStart ? ['session-start', 'first-model-call'] : ['first-model-call'];
    conversation.firesStart = false;
    calls(conversation, { triggers, modelMs, begunByAPrompt: by === 'prompt' });
  }

  /** Runs `next` in `ms`, unless the conversation's turn has ended by then. */
  function inItsTurn(conversation, ms, next) {
    const { turn } = conversation;
    later(ms, () => { if (conversation.turn === turn) next(); });
  }

  /** One model call of the conversation's turn, which carries `requests` of the turn's end that led to it, and each its own hooks make. */
  function calls(conversation, { triggers = ['later-model-call'], modelMs = MODEL_MS, begunByAPrompt = false, requests = 0 } = {}) {
    layer(conversation, 'turn-started');
    const asked = triggers.filter((trigger) => {
      if (conversation.claims && countsAsPrompted({ trigger, begunByAPrompt })) recordsAsPrompted(conversation);
      return asks(conversation, trigger);
    });
    const carried = requests + asked.length;
    requested.push(carried);
    inItsTurn(conversation, hookRunsOnFor(), () => takesInItsNotices(conversation));
    inItsTurn(conversation, modelMs, () => (conversation.failsNext ? failsACall(conversation) : answersACall(conversation, carried)));
  }

  function recordsAsPrompted(conversation) {
    conversation.recordedAt = now;
    wakes = withRunStarted(wakes, { session: conversation.session, holder: agy, keptForItsHolder: true, prompted: true }, read());
  }

  function hookRunsOnFor() {
    if (!postsInTheNextHook) return HOOK_MS;
    postsInTheNextHook = false;
    posts();
    return HOOK_WITH_A_POST_MS;
  }

  function takesInItsNotices(conversation) {
    for (const { ids: shown, of: ended } of conversation.notices.splice(0)) {
      conversation.shown.push(...shown);
      if (ended !== undefined) ended.endTold = true;
    }
  }

  function failsACall(conversation) {
    conversation.failsNext = false;
    ends(conversation, 'failed-turn-end');
  }

  function answersACall(conversation, requests) {
    const shown = conversation.shown.splice(0);
    for (const each of messages.filter(({ message }) => shown.includes(message.id.toString()))) each.readBy = conversation.name;
    conversation.prompts += shown.length;
    layer(conversation, 'in-turn');
    const starts = shown.length > 0 && conversation.leavesTheRequest ? 0 : requests;
    const answersWithACommand = shown.length > 0 && !(conversation.answersInText && requests === 0);
    for (let started = 0; started < starts; started += 1) startsReceiver(conversation);
    inItsTurn(conversation, STEP_MS, () => {
      if (starts > 0 || answersWithACommand || conversation.notices.length > 0) calls(conversation);
      else ends(conversation, 'turn-end');
    });
  }

  function ends(conversation, trigger) {
    const { turn } = conversation;
    layer(conversation, 'turn-ended');
    if (asks(conversation, trigger) && turn.sentBack < SEND_BACKS_IN_A_TURN) {
      turn.sentBack += 1;
      inItsTurn(conversation, STEP_MS, () => calls(conversation, { requests: 1 }));
      return;
    }
    conversation.turn = undefined;
    if (trigger === 'failed-turn-end') conversation.held.push(...conversation.notices.splice(0));
    if (conversation.typed.length > 0) begins(conversation, 'prompt', conversation.typed.shift());
    else beginsByANotice(conversation);
  }

  /** Ends the conversation's turn with no hook; what it was handed and has not read by then it never reads. */
  function stops(conversation) {
    conversation.neverReads = new Set(handed.filter(({ id, to }) => to === conversation.name && !read().has(id)).map(({ id }) => id));
    Object.assign(conversation, { turn: undefined, typed: [], notices: [], held: [], shown: [], failsNext: false });
    if (!receivers.has(conversation.lastStarted)) conversation.stoppedWithout = conversation.lastStarted;
  }

  function posts() {
    const id = BoardId.parse(`01JDQ0000000000000000P${String(messages.length).padStart(4, '0')}`);
    messages.push({ message: { id, from: builder, thread: id, text: 'posted', verifiedBy: 'credential' } });
    return id.toString();
  }

  const named = (name) => conversations.find((each) => each.name === name);
  return {
    handed,
    turns,
    /** How often each turn was sent back, in the order they began. */
    sentBack: () => begun.map(({ sentBack }) => sentBack),
    /** How many requests for a receiver each model call carried. */
    requested,
    /** Types the first prompt of a new conversation; `firesStart` is false for `/btw` and `/fork`, of which agy runs no `SessionStart`, `claims` where the board does not take that it was prompted, and `listed` for `/btw`, which agy's list does not hold.
     * `answersInText` has its agent answer a message shown with no request beside it in plain text, so no call follows, and `leavesTheRequest` has it answer a message alone, and heed a request only at a call that shows none. */
    opens: (name, { firesStart = true, claims = true, listed = true, answersInText = false, leavesTheRequest = false } = {}) => {
      const conversation = { name, session: SessionId.parse(`conversation-${name}`), firesStart, claims, listed, answersInText, leavesTheRequest, prompts: 0, typed: [], notices: [], held: [], shown: [], failsNext: false, neverReads: new Set(), gone: false };
      conversations.push(conversation);
      begins(conversation, 'prompt');
    },
    /** Types a prompt in the conversation, which its model takes `modelMs` to answer. */
    prompts: (name, { modelMs } = {}) => begins(named(name), 'prompt', modelMs),
    /** A background command of the agent's own ends in the conversation. */
    taskEnds: (name) => notices(named(name), { by: 'task', ids: [] }),
    /** The next model call of the conversation to be answered fails instead. */
    fails: (name) => { named(name).failsNext = true; },
    /** Stops the conversation's running receiver without handing over a message, through its real walk exit. */
    endsReceiverQuietly: (name) => {
      for (const receiver of receivers) if (receiver.of.name === name) receiver.stopped = true;
    },
    isToFail: (name) => named(name).failsNext,
    /** Escape: the turn runs no further, and no hook says so. The end of a receiver agy has noticed by then is told. */
    aborts: (name) => {
      takesInItsNotices(named(name));
      stops(named(name));
    },
    /** The conversation goes, dismissed or deleted, its receivers killed with it. */
    goes: (name) => {
      stops(named(name));
      named(name).gone = true;
      for (const receiver of [...receivers].filter(({ of }) => of.name === name)) receivers.delete(receiver);
    },
    /** agy is killed, its receivers with it, and started again to take the conversation up, which its user then prompts. The transcript keeps the receivers it holds, and never tells their ends. */
    restartsWith: (name) => {
      agy = { ...agy, pid: agy.pid + 1 };
      receivers.clear();
      conversations.forEach(stops);
      for (const each of conversations) Object.assign(each, { gone: each.name !== name, firesStart: false });
      begins(named(name), 'prompt');
    },
    posts,
    /** Posts a message once the hooks of the next model call have looked at the board, and before they end, so a receiver that waits hands it to a call that carries no request for the next. */
    postsAsAHookRuns: () => { postsInTheNextHook = true; },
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
    unread: () => messages.filter(({ readBy }) => readBy === undefined).map(({ message }) => message.id.toString()),
    isRead: (id) => messages.some(({ message, readBy }) => message.id.toString() === id && readBy !== undefined),
    /** What the board tells of the member: its state, and the conversation that state is about. */
    member: () => ({ state: stateOf(record, reading()).state, of: conversations.find(({ session }) => session.toString() === record?.session)?.name }),
  };
}
