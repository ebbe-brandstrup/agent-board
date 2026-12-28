import { BoardRefusal } from '../refusal.mjs';
import { isUnansweredInTime, withCalls } from './asking-again.mjs';
import { onceAborted } from './failures.mjs';

/**
 * How long a run past its end goes on waiting for the server, to let go of what it holds on the board, a view's
 * name, a forwarder's record or a receiver's place as its member's waiter, and to record how it ended: until
 * the server has been silent for one request wait (`timing.requestWait`), the time the board gives a server to
 * answer before it takes a request as unanswered. A server that answers, however slowly, has let all of it go,
 * and leaves nothing for the next run to wait out, while one that is silent holds the end no longer. What is not
 * let go by then lapses by itself, a view by its inactivity, and a record or a waiter by its lease.
 *
 * The server is silent while anything the run asked of it is unanswered, counted from the run's end at the
 * earliest and from its last answer. Time in which nothing is asked, as while the run does work of its own, is
 * no silence of the server's and is not counted; requests left unanswered one after another share the one
 * wait, however often they are asked again; and each answer starts it anew. So a run that makes a finite
 * number of requests ends, on a silent server after one request wait in all.
 *
 * A run that has neither a stop nor a deadline come lets go of things in its own time, which this does not bound.
 *
 * @param {{ clock: import('../system-clock.mjs').Clock, requestWait: number, signal?: AbortSignal, deadline?: number }} timing
 *   `signal` stops the run, where it can be stopped, and `deadline` is its time limit on `clock`, where it has one
 * @returns {Patience}
 *
 * @typedef {object} Patience one for a run, which every connection it makes shares
 * @property {<T>(ask: () => Promise<T>, isAnswer?: (error: unknown) => boolean) => Promise<T>} asking does `ask`, one
 *   request of the server or a connect to it, as one the server has not answered until it settles; `isAnswer` says
 *   whether a failure of it is the server's answer, which none is where not given
 * @property {<T>(work: Promise<T>) => Promise<T | undefined>} within what `work` settles as, or undefined where the
 *   server has been silent for as long as the run waits first
 */
export function patienceOf({ clock, requestWait, signal, deadline = Infinity }) {
  const waiting = new Set();
  let end = deadline;
  let unanswered = 0;
  let silentFor = 0;
  let silentSince;
  let counting = new AbortController();
  const isOver = () => unanswered > 0 && silentFor >= requestWait;
  /** Counts the silence up to now, makes `change`, and goes on counting where the server is asked and the run has an end. */
  const noted = (change) => {
    counting.abort();
    if (silentSince !== undefined) silentFor += Math.max(0, clock.now() - silentSince);
    silentSince = undefined;
    change();
    if (isOver()) for (const giveUp of waiting) giveUp();
    if (unanswered === 0 || end === Infinity || isOver()) return;
    counting = new AbortController();
    silentSince = Math.max(end, clock.now());
    const left = silentSince - clock.now() + requestWait - silentFor;
    clock.sleep(left, { signal: counting.signal }).then(() => noted(() => { silentFor = requestWait; }), () => {});
  };
  onceAborted(signal, () => noted(() => { end = Math.min(end, clock.now()); }));
  return {
    asking: async (ask, isAnswer = () => false) => {
      noted(() => { unanswered += 1; });
      let isAnswered = false;
      try {
        const answer = await ask();
        isAnswered = true;
        return answer;
      } catch (error) {
        isAnswered = isAnswer(error);
        throw error;
      } finally {
        noted(() => {
          unanswered -= 1;
          if (isAnswered) silentFor = 0;
        });
      }
    },
    within: async (work) => {
      const { promise, resolve } = Promise.withResolvers();
      waiting.add(resolve);
      if (isOver()) resolve();
      try {
        return await Promise.race([work, promise]);
      } finally {
        waiting.delete(resolve);
      }
    },
  };
}

/** The calls of a connection that wait for the server: its requests, the flush of what it published, and its closing. */
const WAITING_CALLS = ['request', 'requestStored', 'flush', 'close'];

/** The connection `nc`, each call of it that waits for the server asked as `patience` counts it, and everything else its own. */
export function askingWith(patience, nc) {
  const isAnswer = (error) => !isUnansweredInTime(error) && !nc.isClosed();
  return withCalls(nc, Object.fromEntries(WAITING_CALLS.map((name) => [name, (...args) => patience.asking(async () => nc[name](...args), isAnswer)])));
}

/**
 * The operations of a command that goes on past its end to record it, each waited for as `patience` says and
 * refused `no-board` where the server is silent for longer, since what it would have answered is then not known.
 *
 * @param {Patience} patience
 * @param {string} where the board, as the refusal names it
 * @param {number} requestWait the silence the refusal says, in milliseconds
 * @returns {<T>(work: Promise<T>) => Promise<T>}
 */
export function finishingBy(patience, where, requestWait) {
  return async (work) => {
    const settled = await patience.within(work.then((value) => ({ value })));
    if (settled === undefined) throw new BoardRefusal('no-board', `the NATS board at ${where} left what the command asked of it unanswered for ${requestWait} milliseconds past its stop or its time limit`);
    return settled.value;
  };
}
