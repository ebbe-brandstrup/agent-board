/** The members every contract case runs with, and who works with whom among them. */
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

/** The recorder's member, granted to read every member of the contract's grants and to address no one. */
export const RECORDER = 'run/recorder';

export const RECORDER_GRANTS = Object.freeze({ members: { [RECORDER]: { read: Object.values(MEMBERS) } } });
