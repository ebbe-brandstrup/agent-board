/** How many times a receiver renews its waiter lease within the lease each renewal writes. */
export const RENEWALS_PER_LEASE = 3;

/**
 * Arms a receiver as its member's, then writes what the receiver is to the member's record
 * (`member-events.mjs`): its arming, its renewals, its end, and its harness process's end. Every
 * event names the receiver as the waiter and its session, and carries the receiver's clock as `at`.
 *
 * It arms first, with `armReceiver`, then records the arming (`waiter-armed`) at once, with a lease of
 * `presence` and the harness process the receiver serves, read before arming: the board lets in only
 * the arming of the receiver it holds armed, so the record never names a receiver before the board
 * does. The answer then writes:
 *
 * - `renewLease()` moves the waiter lease to `presence` from now (`renewed`).
 * - `end()` records, where the receiver's session has ended by then (`sessionEnded`), whatever ended
 *   the receiver, the end of the harness process the arming recorded (`harness-ended`); then it ends
 *   the receiver's waiter (`waiter-ended`), so its waiter is not attached for the rest of the lease.
 *   The harness end comes first: one that names no harness process applies only while this
 *   receiver is the record's waiter, which the waiter's end then stops it being.
 *
 * Which record each write changes is the record's rules' to decide, not this writer's: a renewal and
 * a waiter's end apply only while this receiver is the one the board holds armed and the record's
 * waiter, and a harness end only where the record names the harness process it names or, naming
 * none, where it names none either and this receiver is still its waiter. The board reads its armed
 * receiver when it makes the change, so a receiver retired by a newer arming made before then
 * renews and ends nothing, however it ends, whether or not the newer one has recorded its arming
 * yet. An arming made between that read and the change's commit is not seen by it: the receiver's
 * end then still applies, and the member reads deaf until the newer arming is recorded.
 *
 * Every write refuses as `recordBaseline` does.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {import('../member-id.mjs').MemberId} input.member
 * @param {import('../session-id.mjs').SessionId} input.session
 * @param {import('../ids.mjs').BoardId} input.receiver
 * @param {number} input.presence the waiter lease in milliseconds
 * @param {{ now: () => number, sessionEnded: () => boolean, harnessProcess: () => Promise<import('../member-record.mjs').HarnessProcess | undefined> }} input.effects
 *   the receiver's clock, whether its session has ended, and its harness process, undefined where it
 *   cannot be read
 * @returns {Promise<{ leaseRenewalDue: number, renewLease: () => Promise<number>, end: () => Promise<void> }>}
 *   once armed and the arming written; `leaseRenewalDue` and what `renewLease` resolves to are when
 *   the next renewal of the waiter lease is due, `RENEWALS_PER_LEASE` to a lease
 */
export async function armedWaiter({ port, member, session, receiver, presence, effects }) {
  const harness = await effects.harnessProcess();
  await port.armReceiver(member, receiver);
  const recorded = (kind, fields = {}, at = effects.now()) => port.recordBaseline(member, { kind, session, waiter: receiver, at, ...fields });
  const leased = async (kind, fields = {}) => {
    const at = effects.now();
    await recorded(kind, { until: at + presence, ...fields }, at);
    return at + presence / RENEWALS_PER_LEASE;
  };
  return {
    leaseRenewalDue: await leased('waiter-armed', { harness }),
    renewLease: () => leased('renewed'),
    end: async () => {
      if (effects.sessionEnded()) await recorded('harness-ended', { harness });
      await recorded('waiter-ended');
    },
  };
}
