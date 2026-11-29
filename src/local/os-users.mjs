import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';

/**
 * Finds the operating-system user id of each user a grants table names.
 *
 * @param {Iterable<string>} names user names
 * @returns {Map<string, number>} each name's user id; a name no user on this machine has is left out
 */
export function userIdsOf(names) {
  return userIdCache()(names);
}

/**
 * A lookup of user ids that asks the machine about each name once, whatever the answer, for a
 * process that needs the same names again and again.
 *
 * @param {(name: string) => number | undefined} [lookUp] a user's id by name, undefined for no such user
 * @returns {(names: Iterable<string>) => Map<string, number>} as `userIdsOf`
 */
export function userIdCache(lookUp = userIdOf) {
  const known = new Map();
  return (names) => {
    const asked = [...new Set(names)];
    for (const name of asked) if (!known.has(name)) known.set(name, lookUp(name));
    return new Map(asked.filter((name) => known.get(name) !== undefined).map((name) => [name, known.get(name)]));
  };
}

function userIdOf(name) {
  const running = userInfo();
  return running.username === name ? running.uid : idOfNamedUser(name);
}

/** Asks `id -u`, the POSIX way to find a user's id by name; Node reads only the running user's. */
function idOfNamedUser(name) {
  try {
    const written = execFileSync('id', ['-u', '--', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return /^\d+$/.test(written) ? Number(written) : undefined;
  } catch {
    return undefined;
  }
}
