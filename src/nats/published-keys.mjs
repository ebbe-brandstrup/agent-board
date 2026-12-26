import { writtenOnRevision } from './key-revisions.mjs';
import { textOf } from './stored-messages.mjs';

/**
 * What a key holds that the grants give nothing for any longer. A key is emptied rather than removed, so
 * every forwarder that reads on from its place sees the change.
 */
export const NOTHING = '';

/** What a write whose answer never came is taken to have done: nothing known, so the next pass reads what is held. */
const unknown = async () => ({ text: undefined, revision: 0 });

/**
 * @typedef {Map<string, { text: string | undefined, revision: number }>} HeldKeys the text each key of a
 *   bucket holds and its revision, the text undefined where it cannot be read
 */

/**
 * The writes that bring the keys a bucket holds to what the grants give: one for each key whose text
 * differs from the one held, and one that empties each key the grants give nothing for any longer.
 *
 * @param {Map<string, string>} given the text of each key
 * @param {HeldKeys} held
 * @returns {{ key: string, text: string, revision: number }[]} each on the revision held, 0 for a key that
 *   holds nothing
 */
export function keysToWrite(given, held) {
  const dropped = [...held.keys()].filter((key) => !given.has(key)).map((key) => [key, NOTHING]);
  return [...given, ...dropped]
    .filter(([key, text]) => held.get(key)?.text !== text)
    .map(([key, text]) => ({ key, text, revision: held.get(key)?.revision ?? 0 }));
}

/**
 * The keys of `bucket` that a forwarder publishes from the grants tables, over the passes of its run.
 *
 * - `follow(client, progressed)` reads what was written to the bucket since the last call, by any
 *   forwarder, so it costs one request where nothing was, and calls `progressed` after each entry read. A
 *   pass calls it before it reads the grants tables.
 * - `publish(client, given, progressed)` writes what `keysToWrite` gives, each only where its key still
 *   holds what was read of it, and calls `progressed` after each.
 *
 * What is held is read before the tables, so a text written on what was read comes from tables at least
 * as new as those the held one came from. A forwarder that was paused between the two, or that runs
 * beside another, therefore never puts an older text in the place of a newer one: its write is refused,
 * and its next pass reads what came first.
 *
 * @param {string} bucket one of `BUCKETS`
 * @returns {{ follow: (client: object, progressed: () => Promise<void>) => Promise<void>,
 *   publish: (client: object, given: Map<string, string>, progressed: () => Promise<void>) => Promise<void> }}
 */
export function publishedKeys(bucket) {
  const prefix = `$KV.${bucket}.`;
  const held = new Map();
  let next = 1;
  return {
    follow: async (client, progressed) => {
      for (;;) {
        const entry = await client.first(`KV_${bucket}`, `${prefix}>`, next);
        if (entry === null) return;
        next = entry.seq + 1;
        held.set(entry.subject.slice(prefix.length), { text: textOf(entry), revision: entry.seq });
        await progressed();
      }
    },
    publish: async (client, given, progressed) => {
      for (const write of keysToWrite(given, held)) {
        await writtenOnRevision(client, { bucket, ...write }, unknown);
        await progressed();
      }
    },
  };
}
