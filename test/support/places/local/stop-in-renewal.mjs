import { tookTheMarker } from '../process-marker.mjs';
import { pauseOnLanding } from '../harness/pause-on-landing.mjs';

/**
 * Loaded with `--import` into a board command's processes: in the first `board forward` process
 * that loads it, it stops the process once the second write of its lease has landed, a renewal
 * rather than the claim, before the renewal runs its remaining steps (`pauseOnLanding`). A write of
 * the lease lands as a version's file in the lease's place. The first such process is the one that
 * makes the file `BOARD_STOP_IN_RENEWAL_MARKER` and writes its process id in it (`tookTheMarker`);
 * every later process runs as it is.
 */
if (process.argv.includes('forward') && tookTheMarker(process.env.BOARD_STOP_IN_RENEWAL_MARKER)) {
  pauseOnLanding(/\/forwarders\/lease\/-?\d+\/\d+\.json$/, { nth: 2 });
}
