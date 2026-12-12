/**
 * Runs a walk, a generator that decides from values and yields each effect it needs as an ask, to
 * its end. Each yielded ask `{ ask: <kind>, ... }` is answered by `answers[<kind>]`, and the value
 * that answer resolves to is passed back to the walk. An answer that fails is thrown into the walk
 * at its ask, so the walk, not the caller, decides what a failure means.
 *
 * @param {Generator<{ ask: string }, unknown, unknown>} walk
 * @param {Record<string, (ask: object) => unknown>} answers an answer for each kind of ask the walk makes
 * @param {string} what the walk, as an unanswered ask names it
 * @returns {Promise<unknown>} the walk's result
 * @throws {Error} where the walk asks for a kind `answers` holds no answer for, once the walk is
 *   closed, its `finally` blocks run; whatever the walk throws
 */
export async function answeredWalk(walk, answers, what) {
  let step = walk.next();
  while (!step.done) {
    const { ask } = step.value;
    if (!Object.hasOwn(answers, ask)) {
      walk.return();
      throw new Error(`${what} asked for ${ask}, which nothing answers`);
    }
    let answer;
    try {
      answer = await answers[ask](step.value);
    } catch (error) {
      step = walk.throw(error);
      continue;
    }
    step = walk.next(answer);
  }
  return step.value;
}
