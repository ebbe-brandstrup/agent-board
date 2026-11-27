import path from 'node:path';
import { BoardRefusal } from './refusal.mjs';
import { kinded } from './shape.mjs';

/** The fields each adapter's configuration takes besides `adapter`. */
const ADAPTERS = {
  local: { folder: 'text?' },
  nats: { server: 'text', issuer: 'text', ca: 'text?' },
};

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
 * @typedef {{ adapter: 'local', folder: string }} LocalBoard
 * @typedef {{ adapter: 'nats', server: string, issuer: string, ca?: string }} NatsBoard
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
 * relative folder variable counts as unset.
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
 *   not an absolute path
 */
export function readConfig({ env, platform, readFile, homedir }) {
  const folders = userFolders(env, PLATFORMS[platform === 'win32' ? 'win32' : 'other'], homedir);
  const location = env.BOARD_CONFIG ? { path: env.BOARD_CONFIG, mayBeAbsent: false } : { path: folders.config, mayBeAbsent: true };
  const configured = kinded(loadFile(readFile, location), { key: 'adapter', kinds: ADAPTERS, absent: 'local' }, REFUSAL);
  const board = configured.adapter === 'local' ? { ...configured, folder: localFolder(configured.folder, folders) } : configured;
  return Object.freeze(board);
}

function userFolders(env, platform, homedir) {
  const folder = ([variable, underHome]) => {
    const named = env[variable];
    return named && platform.isAbsolute(named) ? named : platform.paths.join(homedir, ...underHome);
  };
  return {
    isAbsolute: platform.isAbsolute,
    config: platform.paths.join(folder(platform.config), 'board', 'config.json'),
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

function localFolder(folder, { isAbsolute, defaultFolder }) {
  if (folder === undefined) return defaultFolder;
  if (!isAbsolute(folder)) {
    throw new BoardRefusal('bad-config', `the local board's folder must be an absolute path, not ${JSON.stringify(folder)}`);
  }
  return folder;
}
