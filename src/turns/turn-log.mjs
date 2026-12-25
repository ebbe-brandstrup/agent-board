/**
 * The turns of one session as a harness's reader finds them, entry by entry, in the harness's own
 * record. Each reader says what an entry means in these words, so what a turn is stays one thing on
 * every harness.
 *
 * - `begin(id)` begins a turn. One still going on was left behind, as where its process was killed, so it is cut off.
 * - `given({ text, typed })` is a prompt the model was given in the turn that goes on.
 * - `said(text)` is the text the agent ended a message with, which takes the place of an earlier one's.
 *   A turn cut off that the agent then says more in had not ended.
 * - `end(how)` ends the turn that goes on, `whole` or `cut`.
 * - `takenBack()` says the turn that goes on was never one: its harness gave its prompt back to its user before any answer.
 * - `turns()` gives them, oldest first.
 *
 * What comes where no turn goes on belongs to none, and is left out.
 *
 * @returns {{ begin: (id: string) => void, given: (prompt: { text: string, typed: boolean }) => void, said: (text: string) => void,
 *   end: (how: 'whole' | 'cut') => void, takenBack: () => void, turns: () => import('../turn-end.mjs').HarnessTurn[] }}
 */
export function turnLog() {
  const turns = [];
  const last = () => turns.at(-1);
  const going = () => (last()?.ended === undefined ? last() : undefined);
  const change = (turn, fields) => {
    if (turn !== undefined) turns[turns.length - 1] = { ...turn, ...fields };
  };
  return {
    begin: (id) => {
      change(going(), { ended: 'cut' });
      turns.push({ id, prompts: [], reply: undefined, ended: undefined });
    },
    given: (prompt) => change(going(), { prompts: [...(going()?.prompts ?? []), prompt] }),
    said: (reply) => change(last()?.ended === 'whole' ? undefined : last(), { reply, ended: undefined }),
    end: (ended) => change(going(), { ended }),
    takenBack: () => { if (going() !== undefined) turns.pop(); },
    turns: () => [...turns],
  };
}
