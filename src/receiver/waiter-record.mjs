/** How many times a receiver renews its waiter lease within the lease each renewal writes. */
export const RENEWALS_PER_LEASE = 3;

/**
 * Arms a receiver as its member's by writing what the receiver is to the member's record
 * (`member-events.mjs`): its arming, its renewals, its end, and its harness process's end. Every
 * event names the receiver as the waiter and its session, and carries the receiver's clock as `at`.
 *
 * It arms with one write (`waiter-armed`), in place of the receiver it reads armed just before
 * (`armedReceiver`), which makes the receiver the member's armed receiver, the record's waiter, with
 * a lease of `presence` and the harness process the receiver serves, read before arming, so no
 * reader sees the receiver armed and not yet present. The read sees every arming that landed
 * before it, so an arming is left out only where another receiver armed between that read and the
 * write, or where the write is made again after a newer arming, as by a store retrying it or by
 * this process resumed after a pause; this receiver is then not armed. The answer then writes:
 *
 * - `renewLease()` moves the waiter lease to `presence` from now (`renewed`).
 * - `end()` records, where the receiver's session has ended by then (`sessionEnded`), whatever ended
 *   the receiver, the end of the harness process the arming recorded (`harness-ended`); then it ends
 *   the receiver's waiter (`waiter-ended`), so its waiter is not attached for the rest of the lease.
 *
 * Which record each write changes is the record's rules' to decide, not this writer's: a renewal and
 * a waiter's end apply only while the record holds this receiver as its waiter, and a harness end
 * only where the record names the harness process it names or, naming none, where it names none
 * either and this receiver is its waiter. The waiter is read from the record the change commits on,
 * so a receiver a newer arming retired renews and ends nothing, however it ends.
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
  const replaces = await port.armedReceiver(member);
  const recorded = (kind, fields = {}, at = effects.now()) => port.recordBaseline(member, { kind, session, waiter: receiver, at, ...fields });
  const leased = async (kind, fields = {}) => {
    const at = effects.now();
    await recorded(kind, { until: at + presence, ...fields }, at);
    return at + presence / RENEWALS_PER_LEASE;
  };
  return {
    leaseRenewalDue: await leased('waiter-armed', { harness, replaces }),
    renewLease: () => leased('renewed'),
    end: async () => {
      if (effects.sessionEnded()) await recorded('harness-ended', { harness });
      await recorded('waiter-ended');
    },
  };
}
