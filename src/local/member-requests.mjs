import { ASKS, postRequest, readRequest } from '../forwarder/requests.mjs';
import { answerOfPost, submitPost, submitRead } from '../forwarder/submission.mjs';
import { refuseUnlessDefined } from '../grants.mjs';
import { BoardId } from '../ids.mjs';
import { ownFoldersOf } from './board-folders.mjs';
import { isSettled, isShownTo, refuseMarkUnlessRecipient } from './forwarder.mjs';
import { readGrants } from './grants-folder.mjs';
import { tidyOutbox, writeRequest } from './outbox-requests.mjs';
import { readMessage, readViews, unlessTheViewsCannotBeRead } from './view-reads.mjs';

/** How long a submission tries to reach the board again after a failure: a board in a folder is there or it is not. */
const NO_RETRY_MS = 0;

/** Stands for a message whose views cannot be read, where one with no address stands for one the board does not hold. */
const NOT_READ = Symbol('the views cannot be read');

/**
 * Asks for a post (`submitPost`), under the id given or a fresh one, once the grants define its sender.
 *
 * @returns {Promise<object>} as `openLocalBoard` says of `post`
 */
export async function post(folder, { from, to, text, replyTo, id }, { timing, starter }) {
  const asked = { message: id ?? BoardId.fresh(timing.clock) };
  const own = await ownFoldersOf(folder, from);
  await tidyOutbox(folder, own, timing);
  const grants = await readGrants(folder.grants);
  refuseUnlessDefined(grants, from);
  const held = () => unlessTheViewsCannotBeRead(async () => shownPost(grants, from, await readMessage(folder, asked.message)), undefined);
  const settled = await submitPost(requestsOf(folder, own, held, { timing, starter }), asked, postRequest({ to, text, replyTo }), { from, timing, reachWithin: NO_RETRY_MS });
  return answerOfPost(asked.message, settled);
}

/**
 * Asks for the reader's read of a message (`submitRead`), once the grants define the reader and the
 * views show the read is one the forwarder takes: of a message the board holds, by its recipient.
 *
 * @returns {Promise<{ recorded: boolean }>}
 * @throws {import('../refusal.mjs').BoardRefusal} `unknown-message` and `not-granted` as the forwarder refuses them
 */
export async function markRead(folder, id, reader, { timing, starter }) {
  const own = await ownFoldersOf(folder, reader);
  await tidyOutbox(folder, own, timing);
  const asked = { message: id, fact: ASKS.read, attempt: BoardId.fresh(timing.clock) };
  const grants = await readGrants(folder.grants);
  refuseUnlessDefined(grants, reader);
  const message = await unlessTheViewsCannotBeRead(() => readMessage(folder, id, reader), NOT_READ);
  if (message !== NOT_READ) refuseMarkUnlessRecipient(grants, reader, message.address, id);
  const held = () => unlessTheViewsCannotBeRead(async () => settledView(await readViews(folder, (views) => views.message(asked.message)), reader, asked), undefined);
  return submitRead(requestsOf(folder, own, held, { timing, starter }), asked, readRequest(), { timing, reachWithin: NO_RETRY_MS });
}

/**
 * The member's outbox and the views, as the door `submission.mjs` submits a request through: a
 * request is a file in the outbox, removed once the views show its outcome. Whether the board has
 * a forwarder is its starter's answer.
 */
function requestsOf(folder, own, held, { timing, starter }) {
  return {
    held,
    refusal: (name) => unlessTheViewsCannotBeRead(() => readViews(folder, (views) => views.refusal(own.member, name)), undefined),
    hasForwarder: () => starter.ensure(),
    write: (name, request) => writeRequest(own, name, request, timing),
  };
}

/** The post the board holds, where the sender may read it, so another member's post under the same id is not seen. */
function shownPost(grants, member, message) {
  return isShownTo(grants, member, message.address) ? message.post() : undefined;
}

/** The message, where the views show what the member asked of it is done, whatever else of it can be read. */
function settledView({ address, facts }, member, asked) {
  return isSettled({ post: address, facts: facts() }, member, asked) ? address : undefined;
}
