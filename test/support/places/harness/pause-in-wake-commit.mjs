import { pauseOnFirstLandingIn } from './pause-on-landing.mjs';

/**
 * Loaded with `--import` into a receiver's process: the first time the process commits its member's
 * wake record, it stops itself once the commit has landed its version in the record's place and
 * before the commit moves the place on to that version (`pauseOnFirstLandingIn`), the point at which
 * a commit has changed the record and not yet finished.
 */
pauseOnFirstLandingIn(/\/\.state\/wakes\/-?\d+\/\d+\.json$/);
