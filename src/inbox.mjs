import { isUnread } from './outcomes.mjs';
import { factsAnswered, readOrStandIn } from './unreadable.mjs';

/**
 * What a reader is given of a member's inbox, the messages sent to that member, the same on every
 * board. Who may be given it is the board's to decide first (`refuseUnlessMayListInbox`).
 *
 * @typedef {import('./ids.mjs').BoardId} BoardId
 * @typedef {{ id: BoardId, post: () => import('./records.mjs').Post, facts: () => object, log: () => object[] }} HeldMessage
 *   what reads a message's post, its facts (`heldFacts`) and its log (`heldLog`), each throwing
 *   `unreadableMessage` where it cannot be read
 * @typedef {(import('./records.mjs').Post & { facts: object }) | Readonly<{ id: BoardId, unreadable: string }>} InboxItem
 *   a post whole with its `facts`, as `factsAnswered` gives them, or the stand-in of a message whose
 *   post or facts cannot be read
 */

/**
 * The most one group of an inbox's messages holds, in bytes of text and in messages, so that what a
 * board asks its server for at once stays far under what the server keeps waiting for one connection.
 */
export const INBOX_GROUP = Object.freeze({ bytes: 8 * 1024 * 1024, messages: 500 });

/**
 * @param {HeldMessage} message
 * @returns {InboxItem} a message whose facts cannot be read is its stand-in though its post can be,
 *   since an item without its facts would not say what became of it
 */
export function inboxItem({ id, post, facts, log }) {
  return readOrStandIn(id, () => ({ ...post(), facts: factsAnswered(facts(), log()) }));
}

/**
 * @param {(HeldMessage | undefined)[]} messages messages to one member, oldest first, undefined for one listed
 *   whose post the board does not hold, which is left out
 * @param {{ unread: boolean }} asked `unread` leaves out each one read or returned (`isUnread`), which
 *   is told from which facts are held, so one that cannot be read is judged as any other
 * @returns {InboxItem[]} in the order given
 */
export function inboxShown(messages, { unread }) {
  const held = messages.filter((message) => message !== undefined);
  return held.filter(({ facts }) => !unread || isUnread(facts())).map(inboxItem);
}

/**
 * The groups an inbox's messages are read in, one group after another.
 *
 * @template {{ bytes: number }} T
 * @param {T[]} listed each message's place and the size of its text
 * @returns {T[][]} every one of them, in the order given, each group within `INBOX_GROUP`; one larger
 *   than a group's bytes is a group alone
 */
export function inboxGroups(listed) {
  const groups = [];
  let room = { bytes: 0, messages: 0 };
  for (const one of listed) {
    if (room.messages === 0 || one.bytes > room.bytes) {
      groups.push([]);
      room = { ...INBOX_GROUP };
    }
    groups.at(-1).push(one);
    room = { bytes: room.bytes - one.bytes, messages: room.messages - 1 };
  }
  return groups;
}
