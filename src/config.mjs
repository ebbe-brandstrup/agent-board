import path from 'node:path';
import { BoardRefusal } from './refusal.mjs';
import { kinded } from './shape.mjs';
import { checkedLeases } from './timing.mjs';

/** The board's settings, which every adapter's configuration takes. */
const SETTINGS = { wakeInterval: 'milliseconds?', leases: 'object?' };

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
 * @typedef {{ adapter: 'local', folder: string, wakeInterval: number, leases?: object }} LocalBoard
 * @typedef {{ adapter: 'nats', server: string, issuer: string, ca?: string, wakeInterval: number, leases?: object }} NatsBoard
 */

/**
 * Says which board this installation uses and how to reach it, from values alone.
 *
 * The configuration file is the one `BOARD_CONFIG` names where set, else `board/config.json` under
 * the user's configuration folder (`$XDG_CONFIG_HOME`, else `<home>/.config`; on `win32`
 * `%APPDATA%`, else `<home>\AppData\Roaming`). No file at that standard location means the local
 * board. The local board's folder is the file's `folder` where given, else `board` under the user's
 * state folder (`$XDG_STATE_HOME`, else `<home>/.local/state`; on `win32` `%LOCALAPPDATA%`, else
 * `<home>\AppData\Local`). A configuration without `adapter` is the local board. An empty or
 * relative folder variable counts as unset. A NATS board names its `server`, as a `tls://` or
 * `wss://` URL, or `nats://` or `ws://` for a server on this machine, its `issuer`, the public key
 * of the account its members' credentials are issued for, and, for `tls://` or `nats://`, where its
 * server's certificate authority is not one the system trusts, that authority's file as `ca`.
 * Either board's `wakeInterval` is the shortest time, in milliseconds, between two wakes of a
 * member's session, `DEFAULT_WAKE_INTERVAL_MS` where it sets none. Either board's optional `leases`
 * sets the length in milliseconds of any of the leases `timingOf` names; it is returned as set.
 * Either is returned with `stateFolder`, the user's state folder, where this user's commands keep
 * what they keep on this machine.
 *
 * @param {object} input
 * @param {Record<string, string | undefined>} input.env the process environment
 * @param {string} input.platform as `process.platform`
 * @param {(path: string, encoding: 'utf8') => string | Buffer} input.readFile throws an error with
 *   code `ENOENT` for a file that does not exist
 * @param {string} input.homedir the user's home folder
 * @returns {Readonly<LocalBoard | NatsBoard>}
 * @throws {BoardRefusal} `bad-config` for a `BOARD_CONFIG` naming no file, a file that cannot be
 *   read or is not JSON, an unknown adapter or key, a missing or empty field, or a `folder` that is
 *   not an absolute path, a `wakeInterval` or a lease that is not a whole number of milliseconds above
 *   0, a lease that is unknown, a NATS
 *   `issuer` that is not an account's public key, a NATS `server` that is not reached encrypted or not
 *   on this machine, or a `ca` with a WebSocket server
 */
export function readConfig({ env, platform, readFile, homedir }) {
  const folders = userFolders(env, PLATFORMS[platform === 'win32' ? 'win32' : 'other'], homedir);
  const location = env.BOARD_CONFIG ? { path: env.BOARD_CONFIG, mayBeAbsent: false } : { path: folders.config, mayBeAbsent: true };
  const configured = kinded(loadFile(readFile, location), { key: 'adapter', kinds: ADAPTERS, absent: 'local' }, REFUSAL);
  const board = configured.adapter === 'local' ? { ...configured, folder: localFolder(configured.folder, folders) } : natsBoard(configured);
  const { leases } = configured;
  return Object.freeze({
    ...board,
    stateFolder: folders.state,
    wakeInterval: configured.wakeInterval ?? DEFAULT_WAKE_INTERVAL_MS,
    ...(leases === undefined ? {} : { leases: Object.freeze(checkedLeases(leases)) }),
  });
}

/**
 * @param {Record<string, string | undefined>} env a process's environment
 * @param {string} cwd the folder that process runs in
 * @returns {Record<string, string | undefined>} the environment a process started in another folder
 *   reads the same configuration from: `env`, with a `BOARD_CONFIG` that names its file by a path
 *   relative to `cwd` made to name it from the root
 */
export function configFoundFromAnyFolder(env, cwd) {
  if (!env.BOARD_CONFIG || path.isAbsolute(env.BOARD_CONFIG)) return env;
  return { ...env, BOARD_CONFIG: path.resolve(cwd, env.BOARD_CONFIG) };
}

function userFolders(env, platform, homedir) {
  const folder = ([variable, underHome]) => {
    const named = env[variable];
    return named && platform.isAbsolute(named) ? named : platform.paths.join(homedir, ...underHome);
  };
  return {
    isAbsolute: platform.isAbsolute,
    config: platform.paths.join(folder(platform.config), 'board', 'config.json'),
    state: folder(platform.state),
    defaultFolder: platform.paths.join(folder(platform.state), 'board'),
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

function localFolder(folder, { isAbsolute, defaultFolder }) {
  if (folder === undefined) return defaultFolder;
  if (!isAbsolute(folder)) {
    throw new BoardRefusal('bad-config', `the local board's folder must be an absolute path, not ${JSON.stringify(folder)}`);
  }
  return folder;
}
