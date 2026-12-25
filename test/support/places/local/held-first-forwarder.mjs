import { readFileSync } from 'node:fs';
import { tookTheMarker } from '../process-marker.mjs';

/**
 * Loaded with `--import` into a board command's processes: the first `board forward` process that
 * loads it is held before anything of its own runs, as a forwarder started on a machine that gives
 * it no time would be, until the named pipe `<BOARD_HELD_FORWARDER_MARKER>.go`, which the case makes
 * beforehand, is opened for writing and closed (`heldForwarderEnv`). That first process is the one
 * that makes the file `BOARD_HELD_FORWARDER_MARKER` and writes its process id in it
 * (`tookTheMarker`); every later process runs as it is. A process that finds the marker's folder or
 * the pipe gone, as once the case has closed the fixture, fails here and ends.
 */
const marker = process.env.BOARD_HELD_FORWARDER_MARKER;
if (process.argv.includes('forward') && tookTheMarker(marker)) readFileSync(`${marker}.go`);
