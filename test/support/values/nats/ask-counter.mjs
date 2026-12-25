/**
 * Counts the asks a NATS store makes of its client between two reports of its progress, the most of
 * them being what a forwarder's lease must outlast.
 */
export function askCounter() {
  const counted = { sinceProgress: 0, most: 0, reports: 0 };
  return {
    counted,
    asked: (answer) => {
      counted.sinceProgress += 1;
      counted.most = Math.max(counted.most, counted.sinceProgress);
      return answer;
    },
    progressed: async () => {
      counted.reports += 1;
      counted.sinceProgress = 0;
    },
  };
}
