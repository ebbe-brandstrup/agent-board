import { recordedRefusal } from '../refusal.mjs';
import { heldFacts, heldLog } from '../unreadable.mjs';

/**
 * What a member reads from the local board's published views (`views.mjs`), as values. A message's
 * records count only once the publication mark covers the commit each was published from, so a member
 * sees nothing a whole publication has not shown every member: once its own post or read shows here,
 * every member's head shows it too. Whom a message is between is known without its post, so who may
 * know of it is judged before anything it holds is read.
 */

/** A message the board does not hold, or does not show yet. */
const NOT_SHOWN = Object.freeze({ address: undefined, post: () => undefined, place: () => undefined, facts: () => ({}), log: () => [], rawFacts: () => [] });

/**
 * @param {{ post: { commit: number, address: { from?: object, to?: object } | undefined, record: () => object, place?: () => number } | undefined,
 *   facts: { kind: string, commit: number, record: () => object }[] }} files a message's records as its
 *   links name them, each with the commit it was published from and what gives its record, or throws
 *   why it cannot be read
 * @param {{ commit: number }} mark the publication mark
 * @returns {{ address: { from?: object, to?: object } | undefined, post: () => object | undefined, place: () => number | undefined, facts: () => ReturnType<typeof heldFacts>, log: () => ReturnType<typeof heldLog> }}
 *   whom the message is between, and what reads its post, its facts (`heldFacts`) and its log (`heldLog`), of the records
 *   the mark covers; none of them where it does not cover the post's. Where the post's link does not
 *   say whom the message is between, `address` is undefined, and nobody may know of it. `post()`
 *   throws where the post cannot be read, and so does `place()`, the post's place in the record
 */
export function publishedMessage(files, mark) {
  const covered = (file) => file !== undefined && file.commit <= mark.commit;
  if (!covered(files.post)) return NOT_SHOWN;
  const coveredFacts = files.facts.filter(covered);
  const held = coveredFacts.map(({ kind, record }) => [kind, record]);
  return {
    address: files.post.address,
    post: () => files.post.record(),
    place: () => files.post.place(),
    facts: () => heldFacts(held),
    log: () => heldLog(held),
    rawFacts: () => coveredFacts.map(({ kind, record, place }) => ({ kind, record, place })),
  };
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
 * @returns {import('../forwarder/decisions.mjs').RecordLookUp}
 */
export function lookUpOf({ member, head, messages, refusals }) {
  const messageOf = (id) => messages.get(id.toString()) ?? NOT_SHOWN;
  const addressed = (id) => {
    const { address } = messageOf(id);
    if (address === undefined) return undefined;
    return { ...address, acknowledged: address.to?.equals(member) === true && !head.unacknowledged.includes(id.toString()) };
  };
  return {
    post: (id) => messageOf(id).post(),
    addressed,
    facts: (id) => messageOf(id).facts(),
    log: (id) => messageOf(id).log(),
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
