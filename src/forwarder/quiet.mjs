import { outcomeOf } from '../outcomes.mjs';

/**
 * Whether a message the run follows waits on the forwarder: its delivery was read, and `outcomeOf`
 * finds no outcome among the facts held of it, since the forwarder writes its undeliverable fact once
 * its bound from that delivery has passed. A message whose delivery cannot be read waits on nothing
 * the forwarder can write, as no fact is decided for it before its delivery is read.
 *
 * @param {{ at: string | undefined, facts: Record<string, unknown> }} message when the message was
 *   delivered, undefined where that cannot be read, and the facts held of it, by kind
 * @returns {boolean}
 */
export function waitsOnTheForwarder({ at, facts }) {
  return at !== undefined && outcomeOf(facts) === undefined;
}

/**
 * Whether a forwarder's pass was quiet, the measure its idle spell counts: a pass is not quiet where
 * it took a request for a decision, or where a message the run follows waits on the forwarder
 * (`waitsOnTheForwarder`).
 *
 * @param {{ taken: number, followed: { at: string | undefined, facts: Record<string, unknown> }[] }} pass
 *   how many requests the pass took, and each message the run follows, with its delivery and the
 *   facts held of it
 * @returns {boolean}
 */
export function isQuietPass({ taken, followed }) {
  return taken === 0 && !followed.some(waitsOnTheForwarder);
}
