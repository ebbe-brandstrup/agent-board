/**
 * A member's kept reads (`KeptReads`), held as values in the order they were kept; `ids` is the
 * list itself, so a case reads what is kept after a step.
 *
 * @param {string[]} [ids] the ids kept at the start
 */
export function keptHeld(ids = []) {
  const held = [...ids];
  return {
    held: async () => [...held],
    keep: async (shown) => {
      for (const id of shown) if (!held.includes(id)) held.push(id);
    },
    letGo: async (gone) => {
      for (const id of gone) if (held.includes(id)) held.splice(held.indexOf(id), 1);
    },
    letGoStale: async () => {},
    ids: held,
  };
}
