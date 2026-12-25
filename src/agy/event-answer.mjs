import { BoardRefusal } from '../refusal.mjs';

/**
 * The fixed order in which each part's contribution stands in a composed event answer.
 * `turn` carries only turn-recording diagnostics (`stderr`/`gaveUp`), so text contributions order
 * `brief`, `conversation`, `receiver`, `declared-text`, while `stderr` orders `turn` before `receiver`.
 * A new part adds its name here and contributes to the composition; no part reads another's.
 */
export const CONTRIBUTION_ORDER = Object.freeze(['turn', 'brief', 'conversation', 'receiver', 'declared-text']);

/** What a hook prints where it has nothing to say: agy reads a hook's standard output strictly. */
const NOTHING = '{}';

/**
 * Composes one event's answer from the contributions each part makes to it.
 *
 * Absent (`undefined` / `null`) or empty contributions leave the rest untouched. Text and standard
 * error contributions are ordered strictly by `CONTRIBUTION_ORDER`, regardless of input order;
 * non-empty texts are joined by a blank line (`\n\n`). At most one part may set `decision`, and
 * `gaveUp` is true where any contribution gave up at its deadline.
 *
 * @param {readonly ({ part: string, text?: string, decision?: string, stderr?: string, gaveUp?: boolean } | null | undefined)[]} contributions
 * @returns {{ text: string | undefined, decision: string | undefined, stderr: string, gaveUp: boolean }}
 * @throws {BoardRefusal} `bad-invocation` for non-array/non-object input, an unknown or duplicate
 *   contribution `part`, or multiple parts setting `decision`
 */
export function composeEventAnswer(contributions) {
  if (!Array.isArray(contributions)) {
    throw new BoardRefusal('bad-invocation', 'event answer contributions must be an array');
  }
  const byPart = new Map();
  for (const contribution of contributions) {
    if (contribution === undefined || contribution === null) continue;
    if (typeof contribution !== 'object') {
      throw new BoardRefusal('bad-invocation', 'each event answer contribution must be an object naming its part');
    }
    const { part } = contribution;
    if (typeof part !== 'string' || !CONTRIBUTION_ORDER.includes(part)) {
      throw new BoardRefusal('bad-invocation', `unknown event answer contribution part ${JSON.stringify(part)}; the parts are ${CONTRIBUTION_ORDER.join(', ')}`);
    }
    if (byPart.has(part)) {
      throw new BoardRefusal('bad-invocation', `duplicate event answer contribution for part ${JSON.stringify(part)}`);
    }
    byPart.set(part, contribution);
  }

  const texts = [];
  const stderrParts = [];
  let decision;
  let decisionPart;
  let gaveUp = false;

  for (const part of CONTRIBUTION_ORDER) {
    const entry = byPart.get(part);
    if (entry === undefined) continue;
    if (typeof entry.text === 'string' && entry.text.length > 0) texts.push(entry.text);
    if (typeof entry.decision === 'string' && entry.decision.length > 0) {
      if (decision !== undefined) {
        throw new BoardRefusal('bad-invocation', `multiple event answer contributions set a decision (${JSON.stringify(decisionPart)} and ${JSON.stringify(part)})`);
      }
      decision = entry.decision;
      decisionPart = part;
    }
    if (typeof entry.stderr === 'string' && entry.stderr.length > 0) {
      stderrParts.push(entry.stderr.endsWith('\n') ? entry.stderr : `${entry.stderr}\n`);
    }
    if (entry.gaveUp === true) gaveUp = true;
  }

  return {
    text: texts.length > 0 ? texts.join('\n\n') : undefined,
    decision,
    stderr: stderrParts.join(''),
    gaveUp,
  };
}

/**
 * Serialises a composed event answer into the JSON standard output shape agy reads for `eventName`.
 *
 * - On `Stop`: `{ decision, reason }` when `decision` and `text` are present, `{ decision }` when
 *   only `decision` is present, `'{}'` when neither is present; refuses `text` without `decision`.
 * - On non-`Stop` hooks (`SessionStart`, `PreInvocation`, `PostInvocation`, ...):
 *   `{ injectSteps: [{ systemMessage: { systemMessage: text } }] }` when `text` is present, `'{}'`
 *   when empty; refuses `decision`.
 *
 * @param {string} eventName the agy hook event name (`SessionStart`, `PreInvocation`, `PostInvocation`, `Stop`, ...)
 * @param {{ text?: string, decision?: string }} composed
 * @returns {string}
 * @throws {BoardRefusal} `bad-invocation` when `Stop` carries `text` without `decision` or a non-`Stop` hook carries `decision`
 */
export function serialiseAgyAnswer(eventName, composed) {
  const { text, decision } = composed ?? {};
  const hasText = typeof text === 'string' && text.length > 0;
  const hasDecision = typeof decision === 'string' && decision.length > 0;
  if (eventName === 'Stop') {
    if (hasDecision) return JSON.stringify(hasText ? { decision, reason: text } : { decision });
    if (hasText) throw new BoardRefusal('bad-invocation', 'Stop event answer text requires a decision to carry reason');
    return NOTHING;
  }
  if (hasDecision) {
    throw new BoardRefusal('bad-invocation', `event ${JSON.stringify(eventName)} does not take a decision; only Stop does`);
  }
  return hasText ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }) : NOTHING;
}
