import { existsSync } from 'node:fs';

/**
 * Loaded with `--import` into a case board's commands (`newLocalBoard`): a `board forward` process
 * that loads it while the file `BOARD_FORWARDERS_CLOSED` names is there ends at once and prints
 * nothing, as a forwarder lost before it says anything does, so the command that started it answers
 * that no forwarder could be had. Every other process, and a forwarder started while the file is not
 * there, runs as it is.
 */
const closed = process.env.BOARD_FORWARDERS_CLOSED;
if (process.argv[2] === 'forward' && closed !== undefined && existsSync(closed)) process.exit(0);
