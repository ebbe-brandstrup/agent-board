import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { configFoundFromAnyFolder, readConfig } from '../src/config.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

/** An account's public key, as `nsc` writes one: the issuer of a NATS board's credentials. */
const ISSUER = 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/** The interval a board's receivers wait between waking their sessions where its configuration sets none. */
const DEFAULT_WAKE_INTERVAL = 10_000;

function noFile(path) {
  throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' });
}

/** A file reader over a fixed set of files, recording the paths asked for. */
function filesReader(files) {
  const asked = [];
  const readFile = (path) => {
    asked.push(path);
    return path in files ? files[path] : noFile(path);
  };
  return { readFile, asked };
}

const posixHome = '/home/member';
const posix = (overrides = {}) => ({ env: {}, platform: 'linux', homedir: posixHome, ...overrides });

test('with no configuration file the board is the local board in the default state folder', () => {
  const { readFile, asked } = filesReader({});
  assert.deepEqual(readConfig(posix({ readFile })), { adapter: 'local', folder: '/home/member/.local/state/board', stateFolder: '/home/member/.local/state', wakeInterval: DEFAULT_WAKE_INTERVAL });
  assert.deepEqual(asked, ['/home/member/.config/board/config.json']);
});

test('the XDG variables move both the configuration file and the default folder', () => {
  const { readFile, asked } = filesReader({});
  const env = { XDG_CONFIG_HOME: '/xdg/config', XDG_STATE_HOME: '/xdg/state' };
  assert.deepEqual(readConfig(posix({ env, readFile })), { adapter: 'local', folder: '/xdg/state/board', stateFolder: '/xdg/state', wakeInterval: DEFAULT_WAKE_INTERVAL });
  assert.deepEqual(asked, ['/xdg/config/board/config.json']);
});

for (const env of [
  { XDG_CONFIG_HOME: '', XDG_STATE_HOME: 'relative/state' },
  { XDG_CONFIG_HOME: 'relative/config', XDG_STATE_HOME: '' },
]) {
  test(`empty or relative XDG variables are ignored, as the XDG specification says: ${JSON.stringify(env)}`, () => {
    const { readFile, asked } = filesReader({});
    assert.deepEqual(readConfig(posix({ env, readFile })), { adapter: 'local', folder: '/home/member/.local/state/board', stateFolder: '/home/member/.local/state', wakeInterval: DEFAULT_WAKE_INTERVAL });
    assert.deepEqual(asked, ['/home/member/.config/board/config.json']);
  });
}

test('BOARD_CONFIG names the configuration file in place of the standard location', () => {
  const { readFile, asked } = filesReader({
    '/elsewhere/board.json': JSON.stringify({ adapter: 'nats', server: 'tls://board.example:4222', issuer: ISSUER }),
  });
  const env = { BOARD_CONFIG: '/elsewhere/board.json', XDG_CONFIG_HOME: '/xdg/config' };
  assert.deepEqual(readConfig(posix({ env, readFile })), {
    adapter: 'nats',
    server: 'tls://board.example:4222',
    issuer: ISSUER,
    stateFolder: '/home/member/.local/state',
    wakeInterval: DEFAULT_WAKE_INTERVAL,
  });
  assert.deepEqual(asked, ['/elsewhere/board.json']);
});

test('a BOARD_CONFIG naming no file is refused as bad-config, so a mistyped override never picks another board', () => {
  const { readFile } = filesReader({});
  const env = { BOARD_CONFIG: '/elsewhere/missing.json' };
  assert.throws(() => readConfig(posix({ env, readFile })), refusedAs('bad-config'));
});

test('a BOARD_CONFIG named by a relative path is made to name its file from the root, resolved against the folder the process runs in, and the rest of the environment is kept', () => {
  const env = { BOARD_CONFIG: '../boards/local.json', HOME: '/home/member' };
  assert.deepEqual(configFoundFromAnyFolder(env, '/work/project'), { BOARD_CONFIG: '/work/boards/local.json', HOME: '/home/member' });
  assert.deepEqual(env, { BOARD_CONFIG: '../boards/local.json', HOME: '/home/member' }, 'the environment given is left as it was');
});

test('an environment whose BOARD_CONFIG is absolute, empty or unset is given back as it is, wherever the process runs', () => {
  for (const env of [{ BOARD_CONFIG: '/elsewhere/board.json' }, { BOARD_CONFIG: '' }, { HOME: '/home/member' }]) {
    assert.equal(configFoundFromAnyFolder(env, '/work/project'), env, JSON.stringify(env));
  }
});

test('the configuration is frozen', () => {
  const { readFile } = filesReader({});
  assert.ok(Object.isFrozen(readConfig(posix({ readFile }))));
});

const withFile = (content) => {
  if (typeof content !== 'string') content = JSON.stringify(content);
  const { readFile } = filesReader({ '/c/config.json': content });
  return posix({ env: { BOARD_CONFIG: '/c/config.json' }, readFile });
};

test('a folder field names the local board folder', () => {
  assert.deepEqual(readConfig(withFile({ adapter: 'local', folder: '/srv/board' })), { adapter: 'local', folder: '/srv/board', stateFolder: '/home/member/.local/state', wakeInterval: DEFAULT_WAKE_INTERVAL });
});

test('a configuration with no adapter is the local board', () => {
  assert.deepEqual(readConfig(withFile({ folder: '/srv/board' })), { adapter: 'local', folder: '/srv/board', stateFolder: '/home/member/.local/state', wakeInterval: DEFAULT_WAKE_INTERVAL });
});

test('a nats configuration keeps its certificate authority', () => {
  const nats = { adapter: 'nats', server: 'tls://board.example', issuer: ISSUER, ca: '/etc/board/ca.pem' };
  assert.deepEqual(readConfig(withFile(nats)), { ...nats, stateFolder: '/home/member/.local/state', wakeInterval: DEFAULT_WAKE_INTERVAL });
});

test('a nats server is reached encrypted, or unencrypted only on this machine', () => {
  for (const server of ['tls://board.example:4222', 'wss://board.example', 'nats://127.0.0.1:4222', 'ws://localhost:8080', 'nats://[::1]:4222']) {
    assert.equal(readConfig(withFile({ adapter: 'nats', server, issuer: ISSUER })).server, server);
  }
});

test("a board's wake interval is its configuration's whole number of milliseconds, on either adapter", () => {
  assert.equal(readConfig(withFile({ adapter: 'local', folder: '/srv/board', wakeInterval: 2500 })).wakeInterval, 2500);
  assert.equal(readConfig(withFile({ adapter: 'nats', server: 'tls://board.example', issuer: ISSUER, wakeInterval: 1 })).wakeInterval, 1);
});

const refusals = {
  'a wake interval of 0': { wakeInterval: 0 },
  'a negative wake interval': { wakeInterval: -5 },
  'a wake interval with a fraction of a millisecond': { wakeInterval: 1.5 },
  'a wake interval that is text': { wakeInterval: '10s' },
  'an unknown adapter': { adapter: 'kafka' },
  'nats without an issuer': { adapter: 'nats', server: 'tls://board.example:4222' },
  'nats without a server': { adapter: 'nats', issuer: ISSUER },
  'nats with an empty server': { adapter: 'nats', server: '', issuer: ISSUER },
  'nats with an issuer that is not an account key': { adapter: 'nats', server: 'tls://board.example:4222', issuer: 'https://issuer.example' },
  'nats reached unencrypted on another machine': { adapter: 'nats', server: 'nats://board.example:4222', issuer: ISSUER },
  'nats reached by an unencrypted WebSocket on another machine': { adapter: 'nats', server: 'ws://board.example', issuer: ISSUER },
  'nats with a server that is not a URL': { adapter: 'nats', server: 'board.example', issuer: ISSUER },
  'nats with a server of another scheme': { adapter: 'nats', server: 'https://board.example', issuer: ISSUER },
  'nats over a WebSocket with a ca file': { adapter: 'nats', server: 'wss://board.example', issuer: ISSUER, ca: '/etc/board/ca.pem' },
  'an unknown key': { adapter: 'local', colour: 'blue' },
  'a key of the other adapter': { adapter: 'local', server: 'tls://board.example:4222' },
  'a relative folder': { adapter: 'local', folder: 'board' },
  'a folder that is not text': { adapter: 'local', folder: 7 },
  'an adapter that is not text': { adapter: ['local'] },
  'the adapter "constructor"': { adapter: 'constructor' },
  'a configuration of 7': 7,
  'a configuration of true': true,
  'a file that is not JSON': '{ adapter: local',
};

for (const [name, content] of Object.entries(refusals)) {
  test(`${name} is refused as bad-config`, () => {
    assert.throws(() => readConfig(withFile(content)), refusedAs('bad-config'));
  });
}

test('a configuration file that exists but cannot be read is refused as bad-config', () => {
  const readFile = () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); };
  assert.throws(() => readConfig(posix({ readFile })), refusedAs('bad-config'));
});

const windows = (overrides) => ({ env: {}, platform: 'win32', homedir: 'C:\\Home\\m', ...overrides });

test('on Windows the configuration is under APPDATA and the default folder under LOCALAPPDATA', () => {
  const { readFile, asked } = filesReader({});
  const env = { APPDATA: 'D:\\Roaming', LOCALAPPDATA: 'E:\\Local' };
  assert.deepEqual(readConfig(windows({ env, readFile })), { adapter: 'local', folder: 'E:\\Local\\board', stateFolder: 'E:\\Local', wakeInterval: DEFAULT_WAKE_INTERVAL });
  assert.deepEqual(asked, ['D:\\Roaming\\board\\config.json']);
});

for (const env of [{}, { APPDATA: '', LOCALAPPDATA: 'Local' }, { APPDATA: 'Roaming', LOCALAPPDATA: '' }]) {
  test(`on Windows an unset, empty or relative APPDATA or LOCALAPPDATA falls back under the home folder: ${JSON.stringify(env)}`, () => {
    const { readFile, asked } = filesReader({});
    assert.deepEqual(readConfig(windows({ env, readFile })), { adapter: 'local', folder: 'C:\\Home\\m\\AppData\\Local\\board', stateFolder: 'C:\\Home\\m\\AppData\\Local', wakeInterval: DEFAULT_WAKE_INTERVAL });
    assert.deepEqual(asked, ['C:\\Home\\m\\AppData\\Roaming\\board\\config.json']);
  });
}

test('on Windows a folder field must be a Windows absolute path', () => {
  const env = { BOARD_CONFIG: 'C:\\c.json' };
  const absolute = filesReader({ 'C:\\c.json': JSON.stringify({ folder: 'D:\\board' }) });
  assert.deepEqual(readConfig(windows({ env, readFile: absolute.readFile })), { adapter: 'local', folder: 'D:\\board', stateFolder: 'C:\\Home\\m\\AppData\\Local', wakeInterval: DEFAULT_WAKE_INTERVAL });
  for (const folder of ['board', '/board']) {
    const relative = filesReader({ 'C:\\c.json': JSON.stringify({ folder }) });
    assert.throws(() => readConfig(windows({ env, readFile: relative.readFile })), refusedAs('bad-config'), folder);
  }
});

test("a board's leases are taken as set, on either adapter, and a configuration without them has none", () => {
  const leases = { forwarder: 300, presence: 5000 };
  assert.deepEqual(readConfig(withFile({ adapter: 'local', folder: '/srv/board', leases })).leases, leases);
  assert.deepEqual(readConfig(withFile({ adapter: 'nats', server: 'tls://board.example', issuer: ISSUER, leases })).leases, leases);
  assert.equal(Object.hasOwn(readConfig(withFile({ folder: '/srv/board' })), 'leases'), false);
});

for (const [name, leases] of Object.entries({
  'a lease it does not have': { patience: 5 },
  'a lease of 0': { forwarder: 0 },
  'a lease that is text': { presence: '30s' },
  'leases that are a list': [],
})) {
  test(`${name} is refused as bad-config`, () => {
    assert.throws(() => readConfig(withFile({ adapter: 'local', folder: '/srv/board', leases })), refusedAs('bad-config'));
  });
}
