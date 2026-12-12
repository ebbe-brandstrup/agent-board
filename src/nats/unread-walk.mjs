import { BoardRefusal } from '../refusal.mjs';
import { SUBJECTS } from './subjects.mjs';

/** The kinds of ask a look's walk makes, each answered as `lookWalk` says. */
export const ASKS = Object.freeze({ timeLeft: 'time-left', read: 'read', settle: 'settle', post: 'post' });

/**
 * The rule of a look at a member's unread entries, which entries it works and which it settles, as
 * the requests the look makes of the board, one at a time. The look walks the entries in the order
 * of their sequence in the bucket, oldest first, whatever order the map holds them in. An entry
 * whose message is in `passing` is passed with no request. Any other is worked: one whose key names
 * no message, or whose message's read the board holds, is settled, so the next look starts past it;
 * one whose post the board does not hold is left; the first whose post it holds is the look's
 * message. Before any entry's work but the walk's first it asks whether time is left, and ends
 * where none is, so a look overruns its deadline by one entry's work at most, and works the first
 * entry it does not pass however late it is.
 *
 * Each yielded ask is answered by the value passed back to `next`:
 * - `{ ask: ASKS.timeLeft }`: whether the look's deadline is still ahead.
 * - `{ ask: ASKS.read, address }`: whether the board holds the read of the message at `address`.
 * - `{ ask: ASKS.settle, key }`: nothing, once the entry `key` is removed.
 * - `{ ask: ASKS.post, address }`: the message at `address` handed over, or undefined where the
 *   board holds no such post.
 *
 * @param {Map<string, number>} entries each entry's key with its sequence in the bucket
 * @param {Set<string>} passing the ids of the messages the look is told to pass
 * @returns {Generator<object, object | undefined, unknown>} whose result is the look's message, or
 *   undefined where the walk found none
 */
export function* lookWalk(entries, passing) {
  let worked = false;
  for (const key of [...entries.keys()].sort((a, b) => entries.get(a) - entries.get(b))) {
    const address = addressOrUndefined(key);
    if (address !== undefined && passing.has(address.id.toString())) continue;
    if (worked && !(yield { ask: ASKS.timeLeft })) return undefined;
    worked = true;
    if (address === undefined || (yield { ask: ASKS.read, address })) {
      yield { ask: ASKS.settle, key };
      continue;
    }
    const found = yield { ask: ASKS.post, address };
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Runs a walk to its end, answering each of its asks with the answer `answers` holds for its kind.
 *
 * @param {Generator<object, object | undefined, unknown>} walk as `lookWalk` makes it
 * @param {Record<string, (ask: object) => unknown>} answers an answer for each kind of `ASKS`
 * @returns {Promise<object | undefined>} the walk's result
 * @throws {Error} where the walk asks for a kind `answers` holds no answer for
 */
export async function walkAnswered(walk, answers) {
  let step = walk.next();
  while (!step.done) {
    if (!Object.hasOwn(answers, step.value.ask)) throw new Error(`a look's walk asked for ${step.value.ask}, which nothing answers`);
    step = walk.next(await answers[step.value.ask](step.value));
  }
  return step.value;
}

/** @returns {object | undefined} the address an unread entry's key names, or undefined where it names no message */
export function addressOrUndefined(key) {
  try {
    return SUBJECTS.parseAddress(key);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}
