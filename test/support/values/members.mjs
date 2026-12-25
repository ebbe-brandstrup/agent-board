/** The members the cases run with, and who works with whom among them. */
export const MEMBERS = Object.freeze({
  orchestrator: 'run/orchestrator',
  builder: 'run/builder',
  critic: 'run/critic',
  outsider: 'run/outsider',
  studioCritic: 'studio/agent-board/critic',
});

const { orchestrator, builder, critic, outsider, studioCritic } = MEMBERS;

export const GRANTS = Object.freeze({
  members: {
    [orchestrator]: { address: [builder, critic], read: [builder, critic] },
    [builder]: { address: [critic, orchestrator, studioCritic] },
    [critic]: { address: [builder, orchestrator], read: [builder] },
    [outsider]: {},
    [studioCritic]: { address: [builder] },
  },
});

/** The person whose sessions the members are, whom each of the harness flows' sessions is granted to record as they type. */
export const OWNER = 'owner';

/** The project and effort `critic` works in where `OWNER_GRANTS` define it. */
export const CRITICS_PLACE = Object.freeze({ project: 'agent-board', effort: 'owner-threads' });

/** `GRANTS`, with `OWNER` able to address `critic`, placed in `CRITICS_PLACE`, and `critic` to record what they type to it. */
export const OWNER_GRANTS = Object.freeze({
  members: {
    ...GRANTS.members,
    [OWNER]: { address: [critic] },
    [critic]: { ...CRITICS_PLACE, ...GRANTS.members[critic], address: [...GRANTS.members[critic].address, OWNER], record: [OWNER] },
  },
});

/** The recorder's member, granted to read every member of `GRANTS` and to address no one. */
export const RECORDER = 'run/recorder';

export const RECORDER_GRANTS = Object.freeze({ members: { [RECORDER]: { read: Object.values(MEMBERS) } } });
