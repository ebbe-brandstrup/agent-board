/** The kinds of ask a receiver's walk makes, each answered as `receiverWalk` says. */
export const ASKS = Object.freeze({
  process: 'process', time: 'time', harnessProcess: 'harness-process', armed: 'armed', presence: 'presence', record: 'record', startRun: 'start-run',
  conversations: 'conversations', says: 'says', lastWake: 'last-wake', wait: 'wait', next: 'next', count: 'count', commit: 'commit', facts: 'facts', release: 'release', run: 'run',
  serving: 'serving', attached: 'attached', keptReads: 'kept-reads',
});

/** A receiver's walk, as an ask nothing answers names it (`answeredWalk`). */
export const RECEIVER_WALK = "a receiver's walk";
