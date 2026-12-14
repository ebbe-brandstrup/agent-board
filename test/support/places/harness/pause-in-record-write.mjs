import { pauseOnFirstLandingIn } from './pause-on-landing.mjs';

/**
 * Loaded with `--import` into a receiver's process: the first time the process writes its member's
 * record, it stops itself once the write has landed its version in the record's place and before
 * the write moves the place on to that version (`pauseOnFirstLandingIn`), the point at which a write
 * has changed the record and not yet finished.
 */
pauseOnFirstLandingIn(/\/\.state\/member\/-?\d+\/\d+\.json$/);
