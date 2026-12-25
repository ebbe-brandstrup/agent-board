import { createHash } from 'node:crypto';
import { BoardId } from '../ids.mjs';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';

/**
 * The token that ends a member's tokens wherever another value follows them. A member id's segments
 * are `[A-Za-z0-9_-]+` and a board id is a ULID, so neither is ever `=`, and `=` is a token both a
 * subject and a key-value key take; a member's tokens followed by it therefore never begin another
 * member's.
 */
const END = '=';
const REVOKING = `${END}.revoking`;

const tokens = (member) => member.toSubjectTokens();
const digest = (member) => createHash('sha256').update(member.toString()).digest('hex').slice(0, 40);

/** How many listings a member may have open at once on one stream, such as a receiver's follow and a listing of its unread entries. */
export const VIEWS = 4;
const stars = (length) => '*.'.repeat(length);

/**
 * The NATS board's subjects and keys, the one place their form is written. Members are written as
 * subject tokens, one per segment.
 *
 * The board's records are written by its forwarder alone, each at the **address** of the message it
 * concerns, `<to>.=.<id>.<from>`: `board.post.<address>` the post, and `board.fact.<key>.<address>`
 * each fact, under its key (`factKey`). A reader's grants are therefore a few filters over addresses (`permissions.mjs`): the
 * records of messages to it, and of messages from each member it may read. Beside them the
 * forwarder keeps, by id, `board.id.<id>`, the message's address, for itself alone, so a member
 * learns nothing of a message it may not read, not even that its id is on the board; and, by the
 * request they answer, `board.refused.<owner>.=.<request name>`, and `board.done.<owner>.=.<request name>`
 * for a fact that can happen again: a member may be unable to read the first post of a thread it was
 * handed, whose address its fact is at. For the forwarder alone too, `board.thread.<thread>.<id>.<to>.<from>`
 * is each post that was ever in a thread, its members by digest, so whether a member had a post in one
 * is two gets. `board.form` is the board's first record, which names
 * the form of the others (`form.mjs`). A member writes nothing there: its requests
 * go to its own slots, `req.<digest of the member>.<slot>`, named by a digest so a member's grants
 * can name each of its slots and stay one size whatever the length of its id.
 *
 * - `post`, `fact(key, address)`, `id`, `refused(owner, name)`, `done(owner, name)`, `request(owner, slot)`, `inThread(thread, address)`:
 *   single subjects.
 * - `form`: the one subject that names the form of the board's records.
 * - `parsePost(subject)`, `parseFact(subject)`, `parseAddress(text)`: what they name, read back, a fact's with its `key`.
 * - `postsTo`, `factsTo`, `postsFrom(from, length)`, `factsFrom(from, length)`: the filters of the
 *   records of messages to one member, and of one sender's messages to every recipient whose id has
 *   `length` segments; `=` is never a segment or an id, so another length never matches.
 *   `withId(filter, id)` narrows one of those post or fact filters to one message id.
 * - `ofMemberInThread(thread, member)`: the filters of the posts to it and from it that were ever in the thread.
 * - `requestsOf(member)`, `refusalsOf(member)`, `doneOf(member)`: a member's slots, the refusals of its
 *   requests, and those of its requests that were recorded and leave their outcome there.
 * - `memberKey(member)`: a member's key in the `presence` and `wakes` buckets.
 * - `unreadOf(member)`: a member's entries in the `unread` bucket, keyed by their message's address.
 * - `issued(member, user)`, `issuedTo(member)`: the installation's record of the user keys issued to
 *   a member, in the `issued` bucket; `issuedMember(key)` reads the member back from such a key, and
 *   gives undefined for `revoking`.
 * - `revoking`: the key of the `issued` bucket that names the run whose turn it is to revoke
 *   (`revocation-turn.mjs`). It begins with the token no member's does, so it is no member's key.
 * - `listener(member)`: the name of the member's durable listener, which its permissions bind to it.
 * - `views(member)`: the names of the consumers a member may make for a listing or a follow, `VIEWS`
 *   of them, which its permissions bind to it; each is used by one listing at a time.
 * - `inboxPrefix(member)`: the prefix of the subjects replies and deliveries to the member reach it on.
 */
export const SUBJECTS = Object.freeze({
  form: 'board.form',
  post: (address) => `board.post.${addressText(address)}`,
  fact: (key, address) => `board.fact.${key}.${addressText(address)}`,
  id: (id) => `board.id.${id}`,
  refused: (owner, name) => `board.refused.${tokens(owner)}.${END}.${name}`,
  done: (owner, name) => `board.done.${tokens(owner)}.${END}.${name}`,
  inThread: (thread, { to, id, from }) => `board.thread.${thread}.${id}.${digest(to)}.${digest(from)}`,
  ofMemberInThread: (thread, member) => [`board.thread.${thread}.*.${digest(member)}.*`, `board.thread.${thread}.*.*.${digest(member)}`],
  request: (owner, slot) => `req.${digest(owner)}.${slot}`,
  parsePost: (subject) => {
    if (typeof subject !== 'string' || !subject.startsWith('board.post.')) throw notA('post subject', subject);
    return parseAddress(subject.slice('board.post.'.length), 'post subject');
  },
  parseFact: (subject) => {
    const [, key, address] = /^board\.fact\.([^.]+)\.(.*)$/.exec(subject) ?? [];
    return { key, ...parseAddress(address, 'fact subject') };
  },
  parseAddress: (text) => parseAddress(text, 'message address'),
  postsTo: (member) => `board.post.${tokens(member)}.${END}.>`,
  factsTo: (member) => `board.fact.*.${tokens(member)}.${END}.>`,
  postsFrom: (from, length) => `board.post.${stars(length)}${END}.*.${tokens(from)}`,
  factsFrom: (from, length) => `board.fact.*.${stars(length)}${END}.*.${tokens(from)}`,
  withId: (filter, id) => (filter.endsWith(`.${END}.>`) ? `${filter.slice(0, -1)}${id}.>` : filter.replace(`.${END}.*.`, `.${END}.${id}.`)),
  requestsOf: (member) => `req.${digest(member)}.*`,
  refusalsOf: (member) => `board.refused.${tokens(member)}.${END}.>`,
  doneOf: (member) => `board.done.${tokens(member)}.${END}.>`,
  memberKey: (member) => tokens(member),
  unreadOf: (member) => `${tokens(member)}.${END}.>`,
  issued: (member, user) => `${tokens(member)}.${END}.${user}`,
  issuedTo: (member) => `${tokens(member)}.${END}.*`,
  revoking: REVOKING,
  issuedMember: (key) => (key === REVOKING ? undefined : MemberId.fromSubjectTokens(key.split(`.${END}.`)[0])),
  listener: (member) => `listener-${digest(member)}`,
  views: (member) => Array.from({ length: VIEWS }, (_, index) => `view-${digest(member)}-${index}`),
  inboxPrefix: (member) => `_INBOX.${tokens(member)}.${END}`,
});

/** @param {{ to: MemberId, id: BoardId | string, from: MemberId }} address */
function addressText({ to, id, from }) {
  return `${tokens(to)}.${END}.${id}.${tokens(from)}`;
}

/** Reads `<to>.=.<id>.<from>`. */
function parseAddress(text, what) {
  const parts = typeof text === 'string' ? text.split('.') : [];
  const end = parts.indexOf(END);
  try {
    return Object.freeze({
      to: MemberId.fromSubjectTokens(parts.slice(0, end).join('.')),
      id: BoardId.parse(parts[end + 1]),
      from: MemberId.fromSubjectTokens(parts.slice(end + 2).join('.')),
    });
  } catch (error) {
    if (error instanceof BoardRefusal) throw notA(what, text);
    throw error;
  }
}

function notA(what, text) {
  return new BoardRefusal('bad-record', `${JSON.stringify(text)} is not a ${what} of the board`);
}
