import { isDeepStrictEqual } from 'node:util';
import { BoardRefusal } from '../refusal.mjs';

/**
 * Whether what a member asks for under an id is the post already held there. A post given again
 * under its id is the same post, and only the same: every field its sender gives has to agree.
 *
 * @typedef {import('../ids.mjs').BoardId} BoardId
 * @typedef {import('../member-id.mjs').MemberId} MemberId
 * @typedef {{ from: MemberId, to: MemberId, text: string, replyTo?: BoardId, thread?: BoardId, recordedBy?: MemberId,
 *   fields?: object, attachments?: readonly string[], filedBy?: string }} GivenPost a post as its sender gives it, which a recorded post is too; no
 *   `thread` for a reply that names none, whose thread is the board's to find
 */

/**
 * The post a request asks for, in its sender's terms. One that neither replies nor names a thread
 * heads its own.
 *
 * @param {BoardId} id the post's id, which its request is named for
 * @param {MemberId} writer the member whose request it is
 * @param {import('./requests.mjs').PostRequest} request
 * @returns {GivenPost}
 */
export function givenPost(id, writer, { to, text, replyTo, thread, fields, attachments, filedBy, recordFrom }) {
  return {
    from: recordFrom ?? writer, to, text, replyTo, thread: thread ?? (replyTo === undefined ? id : undefined),
    recordedBy: recordFrom === undefined ? undefined : writer, fields, attachments, filedBy,
  };
}

/**
 * @param {GivenPost} held the post the board holds, or the one an earlier request under the id asks for
 * @param {GivenPost} given
 * @returns {boolean} whether they are one post; a reply given without a thread is the same post whichever it joined
 */
export function samePost(held, given) {
  const sameValue = (name) => (held[name] === undefined ? given[name] === undefined : given[name] !== undefined && held[name].equals(given[name]));
  return ['from', 'to', 'replyTo', 'recordedBy'].every(sameValue)
    && (given.thread === undefined || sameValue('thread'))
    && held.text === given.text && held.filedBy === given.filedBy && isDeepStrictEqual(held.fields, given.fields) && isDeepStrictEqual(held.attachments, given.attachments);
}

/**
 * The refusal of a post under an id the board holds for a different post, which names nothing of that
 * post. It tells whoever asks that the id is taken, one that may not read the post among them, where
 * every other answer about such an id is as for an id the board does not hold: a post cannot be
 * recorded under a taken id, so its sender has to be told to take another.
 */
export function idReused(id) {
  return new BoardRefusal('id-reused', `the board holds a different post under the id ${id}; post again under another id, or under this id with the same sender, recipient, parent, thread, fields, attachments and text`);
}
