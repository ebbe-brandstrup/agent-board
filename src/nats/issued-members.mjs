import { readOr } from '../forwarder/faults-said.mjs';
import { BUCKETS } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * The members the installation has issued a credential to, read from the `issued` bucket as it
 * grows: each call reads only the keys written since the last, so it costs one request where
 * nothing was issued. A member stays once issued. Its credentials may have been revoked since, and
 * then the server refuses whatever it would write, and any request it wrote before the revocation is
 * refused once and removed. A key that names no member names nobody whose requests could be decided,
 * so it is said to `sayFault` and passed over. Each call reports its progress after each key it reads.
 *
 * @returns {{ since: (client: object, sayFault: import('../forwarder/faults-said.mjs').SayFault,
 *   progressed: () => Promise<void>) =>
 *   Promise<import('../member-id.mjs').MemberId[]> }}
 */
export function issuedMembers() {
  const members = new Map();
  let next = 1;
  return {
    since: async (client, sayFault, progressed) => {
      for (;;) {
        const entry = await client.first(`KV_${BUCKETS.issued}`, `$KV.${BUCKETS.issued}.>`, next);
        if (entry === null) break;
        next = entry.seq + 1;
        const { value: member } = readOr(entry.subject, () => SUBJECTS.issuedMember(entry.subject.slice(`$KV.${BUCKETS.issued}.`.length)), sayFault);
        if (member !== undefined) members.set(member.toString(), member);
        await progressed();
      }
      return [...members.values()];
    },
  };
}
