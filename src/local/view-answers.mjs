import { facts as factTimes } from '../records.mjs';
import { recordedRefusal } from '../refusal.mjs';

/**
 * What a member reads from the local board's published views (`views.mjs`), as values. A message's
 * records count only once the publication mark covers the commit each was published from, so a member
 * sees nothing a whole publication has not shown every member: once its own post or read shows here,
 * every member's head shows it too.
 */

/**
 * @param {{ post: { commit: number, record: object } | undefined, facts: { commit: number, record: object }[] }} files
 *   a message's records as its links name them, each with the commit it was published from
 * @param {{ commit: number }} mark the publication mark
 * @returns {{ post: object | undefined, facts: { delivered?: string, read?: string, answered?: string } }}
 *   the post and the times of its facts, of the records the mark covers; no post and no facts where it
 *   does not cover the post's
 */
export function publishedMessage(files, mark) {
  const covered = (file) => file !== undefined && file.commit <= mark.commit;
  if (!covered(files.post)) return { post: undefined, facts: {} };
  const post = files.post.record;
  return { post, facts: factTimes(files.facts.filter(covered).map(({ record }) => record), post.id) };
}

/**
 * The board's record as a decision about a member's own requests reads it (`isDecided`, `isSettled`),
 * answered from the views, all read through one mark: the messages `messages` holds, as
 * `publishedMessage` gives them, the member's head as of the mark, and the refusals of the member's
 * requests `refusals` holds, as `refusalIn` gives them. A message is acknowledged once it is the
 * member's and its head no longer lists it unacknowledged.
 *
 * @param {{ member: object, head: { unacknowledged: string[] }, messages: Map<string, ReturnType<typeof publishedMessage>>,
 *   refusals: Map<string, BoardRefusal | undefined> }} views
 * @returns {import('../forwarder/decisions.mjs').RecordLookUp & { view: (id: object) => object }}
 */
export function lookUpOf({ member, head, messages, refusals }) {
  const messageOf = (id) => messages.get(id.toString()) ?? { post: undefined, facts: {} };
  const addressed = (id) => {
    const { post } = messageOf(id);
    if (post === undefined) return undefined;
    return { from: post.from, to: post.to, acknowledged: post.to.equals(member) && !head.unacknowledged.includes(id.toString()) };
  };
  return {
    post: (id) => messageOf(id).post,
    addressed,
    facts: (id) => messageOf(id).facts,
    view: (id) => ({ ...messageOf(id), acknowledged: addressed(id)?.acknowledged }),
    refusal: (owner, name) => (owner.equals(member) ? refusals.get(name) : undefined),
  };
}

/**
 * @param {{ commit: number, code: string, why: string, ofOneMessage: boolean } | undefined} view a refusal's view, undefined for none
 * @param {{ commit: number }} mark the publication mark
 * @returns {BoardRefusal | undefined} the refusal, marked as of one message where its view says so, where the mark covers it
 */
export function refusalIn(view, mark) {
  return view === undefined || view.commit > mark.commit ? undefined : recordedRefusal(view);
}

/**
 * The pointers of a source's pages recorded after the place `after`, from the commits the mark
 * covers, at most `limit` of them, in record order.
 *
 * @param {{ entries: { seq: number, commit: number }[] }[]} pages the source's pages, in order
 * @param {{ after: number, mark: { commit: number }, limit: number }} range
 */
export function entriesAfter(pages, { after, mark, limit }) {
  return pages.flatMap(({ entries }) => entries).filter(({ seq, commit }) => seq > after && commit <= mark.commit).slice(0, limit);
}
