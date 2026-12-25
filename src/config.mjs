import path from 'node:path';
import { BoardRefusal } from './refusal.mjs';
import { kinded } from './shape.mjs';
import { checkedLeases } from './timing.mjs';

/** The board's settings, which every adapter's configuration takes. */
const SETTINGS = { wakeInterval: 'milliseconds?', keptReadsFor: 'milliseconds?', leases: 'object?' };

/** The fields each adapter's configuration takes besides `adapter`. */
const ADAPTERS = {
  local: { folder: 'text?', ...SETTINGS },
  nats: { server: 'text', issuer: 'text', ca: 'text?', ...SETTINGS },
};

/**
 * The shortest time between two wakes of a member's session, where a configuration sets none: one
 * wake is a model turn, so a run of messages costs a turn per interval rather than per message.
 */
export const DEFAULT_WAKE_INTERVAL_MS = 10_000;

/**
 * How long a read the board has not answered is kept on this machine to be asked for again, where a
 * configuration sets none: a year. It is a horizon past which a read is given up, not a lease: no
 * holder renews it and nothing waits on it, so it is compared with a time and never given to a timer.
 */
export const DEFAULT_KEPT_READS_FOR_MS = 365 * 24 * 60 * 60_000;

const REFUSAL = { code: 'bad-config', what: 'the board configuration' };

/**
 * How each platform writes paths, and where it keeps a user's configuration and state: the
 * environment variable naming the folder, and the folder under the home it falls back to.
 */
const PLATFORMS = {
  win32: {
    paths: path.win32,
    /** A drive or UNC root: `path.win32.isAbsolute` also accepts `/board` and `\board`, which name a folder on whichever drive is current. */
    isAbsolute: (value) => /^([A-Za-z]:[\\/]|[\\/]{2})/.test(value),
    config: ['APPDATA', ['AppData', 'Roaming']],
    state: ['LOCALAPPDATA', ['AppData', 'Local']],
  },
  other: {
    paths: path.posix,
    isAbsolute: (value) => path.posix.isAbsolute(value),
    config: ['XDG_CONFIG_HOME', ['.config']],
    state: ['XDG_STATE_HOME', ['.local', 'state']],
  },
};

/**
 * @typedef {{ adapter: 'local', folder: string, wakeInterval: number, keptReadsFor: number, leases?: object }} LocalBoard
 * @typedef {{ adapter: 'nats', server: string, issuer: string, ca?: string, wakeInterval: number, keptReadsFor: number, leases?: object }} NatsBoard
 */

/**
 * Says which board this installation uses and how to reach it, from values alone.
 *
 * A board named by `BOARD_CONFIG` is that file's, and takes nothing from the user's own folders: its
 * state folder is `BOARD_STATE`, an absolute path, and a local board's folder is the file's `folder`.
 * Otherwise the configuration file is `board/config.json` under the user's configuration folder
 * (`$XDG_CONFIG_HOME`, else `<home>/.config`; on `win32` `%APPDATA%`, else `<home>\AppData\Roaming`),
 * and no file there means the local board. Its folder is the file's `folder` where given, else `board`
 * under the user's state folder (`$XDG_STATE_HOME`, else `<home>/.local/state`; on `win32`
 * `%LOCALAPPDATA%`, else `<home>\AppData\Local`), and the state folder is that user's. `BOARD_STATE`
 * without `BOARD_CONFIG` is refused rather than ignored. A caller resolves a relative `BOARD_CONFIG`
 * or `BOARD_STATE` first (`configFoundFromAnyFolder`). A configuration without `adapter` is the local board. An empty or
 * relative `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `APPDATA` or `LOCALAPPDATA` counts as unset. A NATS board names its `server`, as a `tls://` or
 * `wss://` URL, or `nats://` or `ws://` for a server on this machine, its `issuer`, the public key
 * of the account its members' credentials are issued for, and, for `tls://` or `nats://`, where its
 * server's certificate authority is not one the system trusts, that authority's file as `ca`.
 * Either board's `wakeInterval` is the shortest time, in milliseconds, between two wakes of a
 * member's session, `DEFAULT_WAKE_INTERVAL_MS` where it sets none, and its `keptReadsFor` how long, in
 * milliseconds, a read the board has not answered is kept on this machine to be asked for again,
 * `DEFAULT_KEPT_READS_FOR_MS` where it sets none. Either board's optional `leases`
 * sets the length in milliseconds of any of the leases `timingOf` names; it is returned as set.
 * Either is returned with `stateFolder`, where this run's commands keep what they keep on this machine.
 *
 * @param {object} input
 * @param {Record<string, string | undefined>} input.env the process environment
 * @param {string} input.platform as `process.platform`
 * @param {(path: string, encoding: 'utf8') => string | Buffer} input.readFile throws an error with
 *   code `ENOENT` for a file that does not exist
 * @param {string} input.homedir the user's home folder
 * @returns {Readonly<LocalBoard | NatsBoard>}
 * @throws {BoardRefusal} `bad-config` for a `BOARD_CONFIG` without an absolute `BOARD_STATE`, a
 *   `BOARD_STATE` without `BOARD_CONFIG`, a local board named by `BOARD_CONFIG` with no `folder`, a `BOARD_CONFIG` naming no file, a file that cannot be
 *   read or is not JSON, an unknown adapter or key, a missing or empty field, or a `folder` that is
 *   not an absolute path, a `wakeInterval`, a `keptReadsFor` or a lease that is not a whole number of milliseconds above
 *   0, a lease that is unknown, a NATS
 *   `issuer` that is not an account's public key, a NATS `server` that is not reached encrypted or not
 *   on this machine, or a `ca` with a WebSocket server
 */
export function readConfig({ env, platform, readFile, homedir }) {
  refuseStateWithoutBoard(env);
  const rules = PLATFORMS[platform === 'win32' ? 'win32' : 'other'];
  const place = env.BOARD_CONFIG ? namedPlace(env, rules) : usersPlace(env, rules, homedir);
  const configured = kinded(loadFile(readFile, place.location), { key: 'adapter', kinds: ADAPTERS, absent: 'local' }, REFUSAL);
  const board = configured.adapter === 'local' ? { ...configured, folder: localFolder(configured.folder, place) } : natsBoard(configured);
  const { leases } = configured;
  return Object.freeze({
    ...board,
    stateFolder: place.state,
    wakeInterval: configured.wakeInterval ?? DEFAULT_WAKE_INTERVAL_MS,
    keptReadsFor: configured.keptReadsFor ?? DEFAULT_KEPT_READS_FOR_MS,
    ...(leases === undefined ? {} : { leases: Object.freeze(checkedLeases(leases)) }),
  });
}

/**
 * @param {Record<string, string | undefined>} env a process's environment
 * @param {() => string} cwdOf the folder that process runs in, asked for only where a variable is relative,
 *   so a process whose folder has since been removed still runs where every variable is absolute
 * @returns {Record<string, string | undefined>} the environment a process started in another folder
 *   reads the same configuration from: `env`, with a `BOARD_CONFIG` or `BOARD_STATE` named by a path
 *   relative to that folder made to name it from the root
 * @throws {BoardRefusal} `bad-config` for a relative variable where the folder cannot be read
 */
export function configFoundFromAnyFolder(env, cwdOf) {
  const relative = NAMED_PLACES.filter((name) => env[name] && !path.isAbsolute(env[name]));
  if (relative.length === 0) return env;
  const cwd = folderRelativeTo(relative, cwdOf);
  return { ...env, ...Object.fromEntries(relative.map((name) => [name, path.resolve(cwd, env[name])])) };
}

function folderRelativeTo(relative, cwdOf) {
  try {
    return cwdOf();
  } catch (error) {
    const [named, them] = relative.length === 1 ? [`${relative[0]} names a path`, 'it as an absolute path'] : [`${relative.join(' and ')} name paths`, 'them as absolute paths'];
    throw new BoardRefusal('bad-config', `${named} relative to the folder this command runs in, which cannot be read: ${error?.message ?? error}; give ${them}`);
  }
}

/** The variables that name a board's place, each a path a process started in another folder must read the same. */
const NAMED_PLACES = ['BOARD_CONFIG', 'BOARD_STATE'];

/** @throws {BoardRefusal} `bad-config` for a `BOARD_STATE` with no `BOARD_CONFIG` naming the board it keeps state for, which would otherwise be ignored */
function refuseStateWithoutBoard(env) {
  if (env.BOARD_STATE && !env.BOARD_CONFIG) {
    throw new BoardRefusal('bad-config', 'BOARD_STATE is taken only beside BOARD_CONFIG, which names the board it keeps state for; set BOARD_CONFIG too, or unset BOARD_STATE to use your own board and state folder');
  }
}

/**
 * The place of a board named by `BOARD_CONFIG`: its file, and `BOARD_STATE` as the state folder, which
 * must be absolute; nothing comes from the user's own folders, and a local board must give its folder.
 */
function namedPlace(env, platform) {
  if (!env.BOARD_STATE || !platform.isAbsolute(env.BOARD_STATE)) {
    const given = env.BOARD_STATE ? `${JSON.stringify(env.BOARD_STATE)} is not an absolute path` : 'it is unset';
    throw new BoardRefusal('bad-config', `a board named by BOARD_CONFIG keeps what this run keeps on this machine in BOARD_STATE, and ${given}; set BOARD_STATE to an absolute folder of this run's own, as nothing falls back to the home folder`);
  }
  return {
    location: { path: env.BOARD_CONFIG, mayBeAbsent: false },
    state: env.BOARD_STATE,
    isAbsolute: platform.isAbsolute,
    withNoFolder: () => {
      throw new BoardRefusal('bad-config', "a local board named by BOARD_CONFIG gives its folder in the file, so every member sharing the file shares the board; add \"folder\", an absolute path");
    },
  };
}

/** The place of the user's own board: the standard configuration file, which may be absent, and the user's state folder, under which a local board with no folder is kept. */
function usersPlace(env, platform, homedir) {
  const folder = ([variable, underHome]) => {
    const named = env[variable];
    return named && platform.isAbsolute(named) ? named : platform.paths.join(homedir, ...underHome);
  };
  return {
    location: { path: platform.paths.join(folder(platform.config), 'board', 'config.json'), mayBeAbsent: true },
    state: folder(platform.state),
    isAbsolute: platform.isAbsolute,
    withNoFolder: () => platform.paths.join(folder(platform.state), 'board'),
  };
}

function loadFile(readFile, { path: location, mayBeAbsent }) {
  let text;
  try {
    text = String(readFile(location, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT' && mayBeAbsent) return {};
    throw new BoardRefusal('bad-config', `the board configuration ${location} cannot be read: ${error?.message ?? error}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-config', `the board configuration ${location} is not JSON: ${error.message}`);
  }
}

/** An account's public key: `A` and 55 characters of base32. */
const ACCOUNT_KEY = /^A[A-Z2-7]{55}$/;
/** The schemes a NATS server is reached by, and whether each is encrypted. */
const SCHEMES = { 'tls:': true, 'wss:': true, 'nats:': false, 'ws:': false };
/** The hosts a connection reaches without leaving the machine. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function natsBoard(configured) {
  if (!ACCOUNT_KEY.test(configured.issuer)) {
    throw new BoardRefusal('bad-config', `a NATS board's issuer is the public key of the account its credentials are issued for, not ${JSON.stringify(configured.issuer)}`);
  }
  refuseUnreachableSafely(configured);
  return configured;
}

/**
 * A NATS board is reached encrypted: `tls://` or `wss://`, and `nats://` or `ws://` only to a server
 * on the same machine. A `ca` file is taken for `tls://` and `nats://`; a WebSocket connection takes
 * the system's certificate authorities alone.
 */
function refuseUnreachableSafely({ server, ca }) {
  let url;
  try {
    url = new URL(server);
  } catch {
    throw new BoardRefusal('bad-config', `a NATS board's server is a URL, not ${JSON.stringify(server)}`);
  }
  const encrypted = SCHEMES[url.protocol];
  if (encrypted === undefined) throw new BoardRefusal('bad-config', `a NATS board's server is a tls://, wss://, nats:// or ws:// URL, not ${JSON.stringify(server)}`);
  if (!encrypted && !LOOPBACK.has(url.hostname)) {
    throw new BoardRefusal('bad-config', `a NATS board is reached encrypted, by tls:// or wss://; ${url.protocol}// is taken only for a server on this machine, not ${url.hostname}`);
  }
  if (ca !== undefined && url.protocol.startsWith('ws')) {
    throw new BoardRefusal('bad-config', `a WebSocket connection takes the system's certificate authorities alone, so a ca file is taken only with tls:// or nats://`);
  }
}

function localFolder(folder, { isAbsolute, withNoFolder }) {
  if (folder === undefined) return withNoFolder();
  if (!isAbsolute(folder)) {
    throw new BoardRefusal('bad-config', `the local board's folder must be an absolute path, not ${JSON.stringify(folder)}`);
  }
  return folder;
}
