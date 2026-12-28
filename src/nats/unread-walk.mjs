import { BoardRefusal } from '../refusal.mjs';
import { SUBJECTS } from './subjects.mjs';

/** The kinds of ask a look's walk makes, each answered as `lookWalk` says. */
export const ASKS = Object.freeze({ timeLeft: 'time-left', noLongerUnread: 'no-longer-unread', settle: 'settle', post: 'post' });

/**
 * The rule of a look at a member's unread entries, which entries it works and which it settles, as
 * the requests the look makes of the board, one at a time. The look walks the entries in the order
 * of their sequence in the bucket, oldest first, whatever order the map holds them in. An entry
 * whose message is in `passing` is passed with no request. Any other is worked: one whose key names
 * no message, or whose message is no longer unread, is settled, so the next look starts past it, but for the
 * newest entry, which is left until a newer one is there: it says how far the server has copied the member's
 * posts into the bucket (`postsNotCopiedYet`);
 * one whose post the board does not hold is left; the first whose post it holds is the look's
 * message. The first entry it finds no longer unread is not counted as work, as a member that has read
 * everything has one, kept only to say that place. Before any entry's work but the first it counts it asks
 * whether time is left, and ends where none is, so a look overruns its deadline by two entries' work at most,
 * and finds the message behind the entry kept, however late it is.
 *
 * Each yielded ask is answered by the value passed back to `next`, as `answeredWalk` runs it:
 * - `{ ask: ASKS.timeLeft }`: whether the look's deadline is still ahead.
 * - `{ ask: ASKS.noLongerUnread, address }`: whether the board holds a fact that ends the unread state of the
 *   message at `address`.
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
  let [worked, foundEnded] = [false, false];
  const oldestFirst = [...entries.keys()].sort((a, b) => entries.get(a) - entries.get(b));
  const newest = oldestFirst.at(-1);
  for (const key of oldestFirst) {
    const address = addressOrUndefined(key);
    if (address !== undefined && passing.has(address.id.toString())) continue;
    if (worked && !(yield { ask: ASKS.timeLeft })) return undefined;
    if (address === undefined || (yield { ask: ASKS.noLongerUnread, address })) {
      worked ||= foundEnded;
      foundEnded = true;
      if (key !== newest) yield { ask: ASKS.settle, key };
      continue;
    }
    worked = true;
    const found = yield { ask: ASKS.post, address };
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A look's walk, as an ask nothing answers names it (`answeredWalk`). */
export const LOOK_WALK = "a look's walk";

/** @returns {object | undefined} the address an unread entry's key names, or undefined where it names no message */
export function addressOrUndefined(key) {
  try {
    return SUBJECTS.parseAddress(key);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}
