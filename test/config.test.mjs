import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { configFoundFromAnyFolder, readConfig } from '../src/config.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

/** An account's public key, as `nsc` writes one: the issuer of a NATS board's credentials. */
const ISSUER = 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/** The interval a board's receivers wait between waking their sessions where its configuration sets none. */
const DEFAULT_WAKE_INTERVAL = 10_000;
const A_YEAR = 365 * 24 * 60 * 60_000;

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
  assert.deepEqual(readConfig(posix({ readFile })), { adapter: 'local', folder: '/home/member/.local/state/board', stateFolder: '/home/member/.local/state', wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
  assert.deepEqual(asked, ['/home/member/.config/board/config.json']);
});

test('the XDG variables move both the configuration file and the default folder', () => {
  const { readFile, asked } = filesReader({});
  const env = { XDG_CONFIG_HOME: '/xdg/config', XDG_STATE_HOME: '/xdg/state' };
  assert.deepEqual(readConfig(posix({ env, readFile })), { adapter: 'local', folder: '/xdg/state/board', stateFolder: '/xdg/state', wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
  assert.deepEqual(asked, ['/xdg/config/board/config.json']);
});

for (const env of [
  { XDG_CONFIG_HOME: '', XDG_STATE_HOME: 'relative/state' },
  { XDG_CONFIG_HOME: 'relative/config', XDG_STATE_HOME: '' },
]) {
  test(`empty or relative XDG variables are ignored, as the XDG specification says: ${JSON.stringify(env)}`, () => {
    const { readFile, asked } = filesReader({});
    assert.deepEqual(readConfig(posix({ env, readFile })), { adapter: 'local', folder: '/home/member/.local/state/board', stateFolder: '/home/member/.local/state', wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
    assert.deepEqual(asked, ['/home/member/.config/board/config.json']);
  });
}

test('BOARD_CONFIG names the configuration file in place of the standard location', () => {
  const { readFile, asked } = filesReader({
    '/elsewhere/board.json': JSON.stringify({ adapter: 'nats', server: 'tls://board.example:4222', issuer: ISSUER }),
  });
  const env = { BOARD_CONFIG: '/elsewhere/board.json', BOARD_STATE: '/runs/one/state', XDG_CONFIG_HOME: '/xdg/config' };
  assert.deepEqual(readConfig(posix({ env, readFile })), {
    adapter: 'nats',
    server: 'tls://board.example:4222',
    issuer: ISSUER,
    stateFolder: '/runs/one/state',
    wakeInterval: DEFAULT_WAKE_INTERVAL,
    keptReadsFor: A_YEAR,
  });
  assert.deepEqual(asked, ['/elsewhere/board.json']);
});

test('a BOARD_CONFIG naming no file is refused as bad-config, so a mistyped override never picks another board', () => {
  const { readFile } = filesReader({});
  const env = { BOARD_CONFIG: '/elsewhere/missing.json', BOARD_STATE: '/runs/one/state' };
  assert.throws(() => readConfig(posix({ env, readFile })), refusedAs('bad-config'));
});

test('a BOARD_CONFIG named by a relative path is made to name its file from the root, resolved against the folder the process runs in, and the rest of the environment is kept', () => {
  const env = { BOARD_CONFIG: '../boards/local.json', HOME: '/home/member' };
  assert.deepEqual(configFoundFromAnyFolder(env, () => '/work/project'), { BOARD_CONFIG: '/work/boards/local.json', HOME: '/home/member' });
  assert.deepEqual(env, { BOARD_CONFIG: '../boards/local.json', HOME: '/home/member' }, 'the environment given is left as it was');
});

test('an environment whose BOARD_CONFIG is absolute, empty or unset is given back as it is, wherever the process runs', () => {
  for (const env of [{ BOARD_CONFIG: '/elsewhere/board.json' }, { BOARD_CONFIG: '' }, { HOME: '/home/member' }]) {
    assert.equal(configFoundFromAnyFolder(env, () => '/work/project'), env, JSON.stringify(env));
  }
});

test('the configuration is frozen', () => {
  const { readFile } = filesReader({});
  assert.ok(Object.isFrozen(readConfig(posix({ readFile }))));
});

/** The state folder a run that names its board gives, as BOARD_STATE. */
const STATE = '/runs/one/state';

const withFile = (content) => {
  if (typeof content !== 'string') content = JSON.stringify(content);
  const { readFile } = filesReader({ '/c/config.json': content });
  return posix({ env: { BOARD_CONFIG: '/c/config.json', BOARD_STATE: STATE }, readFile });
};

test('a folder field names the local board folder', () => {
  assert.deepEqual(readConfig(withFile({ adapter: 'local', folder: '/srv/board' })), { adapter: 'local', folder: '/srv/board', stateFolder: STATE, wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
});

test('a configuration with no adapter is the local board', () => {
  assert.deepEqual(readConfig(withFile({ folder: '/srv/board' })), { adapter: 'local', folder: '/srv/board', stateFolder: STATE, wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
});

test('a nats configuration keeps its certificate authority', () => {
  const nats = { adapter: 'nats', server: 'tls://board.example', issuer: ISSUER, ca: '/etc/board/ca.pem' };
  assert.deepEqual(readConfig(withFile(nats)), { ...nats, stateFolder: STATE, wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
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

test("how long a board keeps a read it has not answered is its configuration's whole number of milliseconds, on either adapter, a year where it sets none", () => {
  assert.equal(readConfig(withFile({ adapter: 'local', folder: '/srv/board', keptReadsFor: 2 * A_YEAR })).keptReadsFor, 2 * A_YEAR);
  assert.equal(readConfig(withFile({ adapter: 'nats', server: 'tls://board.example', issuer: ISSUER, keptReadsFor: 1 })).keptReadsFor, 1);
  assert.equal(readConfig(withFile({ folder: '/srv/board' })).keptReadsFor, A_YEAR);
});

const refusals = {
  'a time to keep reads of 0': { keptReadsFor: 0 },
  'a time to keep reads with a fraction of a millisecond': { keptReadsFor: 1.5 },
  'a time to keep reads that is text': { keptReadsFor: '1y' },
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
  'an unknown key': { adapter: 'local', folder: '/srv/board', colour: 'blue' },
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
  assert.deepEqual(readConfig(windows({ env, readFile })), { adapter: 'local', folder: 'E:\\Local\\board', stateFolder: 'E:\\Local', wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
  assert.deepEqual(asked, ['D:\\Roaming\\board\\config.json']);
});

for (const env of [{}, { APPDATA: '', LOCALAPPDATA: 'Local' }, { APPDATA: 'Roaming', LOCALAPPDATA: '' }]) {
  test(`on Windows an unset, empty or relative APPDATA or LOCALAPPDATA falls back under the home folder: ${JSON.stringify(env)}`, () => {
    const { readFile, asked } = filesReader({});
    assert.deepEqual(readConfig(windows({ env, readFile })), { adapter: 'local', folder: 'C:\\Home\\m\\AppData\\Local\\board', stateFolder: 'C:\\Home\\m\\AppData\\Local', wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
    assert.deepEqual(asked, ['C:\\Home\\m\\AppData\\Roaming\\board\\config.json']);
  });
}

test('on Windows a folder field must be a Windows absolute path', () => {
  const env = { BOARD_CONFIG: 'C:\\c.json', BOARD_STATE: 'F:\\run\\state' };
  const absolute = filesReader({ 'C:\\c.json': JSON.stringify({ folder: 'D:\\board' }) });
  assert.deepEqual(readConfig(windows({ env, readFile: absolute.readFile })), { adapter: 'local', folder: 'D:\\board', stateFolder: 'F:\\run\\state', wakeInterval: DEFAULT_WAKE_INTERVAL, keptReadsFor: A_YEAR });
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

test("a board named by BOARD_CONFIG keeps its state in BOARD_STATE, whatever the user's own state folder is", () => {
  const { readFile } = filesReader({ '/c/config.json': JSON.stringify({ folder: '/srv/board' }) });
  const env = { BOARD_CONFIG: '/c/config.json', BOARD_STATE: STATE, XDG_STATE_HOME: '/xdg/state' };
  assert.equal(readConfig(posix({ env, readFile })).stateFolder, STATE);
  const onWindows = filesReader({ 'C:\\c.json': JSON.stringify({ folder: 'D:\\board' }) });
  assert.equal(readConfig(windows({ env: { BOARD_CONFIG: 'C:\\c.json', BOARD_STATE: 'F:\\run', LOCALAPPDATA: 'E:\\Local' }, readFile: onWindows.readFile })).stateFolder, 'F:\\run');
});

test('a board named by BOARD_CONFIG with BOARD_STATE unset, empty or not absolute is refused as bad-config, saying to set it, and never falls back to the home', () => {
  const { readFile } = filesReader({ '/c/config.json': JSON.stringify({ folder: '/srv/board' }) });
  for (const state of [undefined, '', 'relative/state']) {
    const env = { BOARD_CONFIG: '/c/config.json', XDG_STATE_HOME: '/xdg/state', ...(state === undefined ? {} : { BOARD_STATE: state }) };
    const says = state === 'relative/state' ? '"relative/state" is not an absolute path' : 'it is unset';
    assert.throws(() => readConfig(posix({ env, readFile })), (error) => refusedAs('bad-config')(error) && error.message.includes(`BOARD_STATE, and ${says}`), JSON.stringify(state));
  }
  assert.throws(() => readConfig(windows({ env: { BOARD_CONFIG: 'C:\\c.json', BOARD_STATE: '\\state', LOCALAPPDATA: 'E:\\Local' }, readFile: filesReader({ 'C:\\c.json': '{"folder":"D:\\\\board"}' }).readFile })), refusedAs('bad-config'));
});

test('BOARD_STATE without BOARD_CONFIG is refused as bad-config, saying to name the board too or unset it, as it would otherwise be ignored', () => {
  const { readFile } = filesReader({});
  assert.throws(() => readConfig(posix({ env: { BOARD_STATE: STATE }, readFile })), (error) => refusedAs('bad-config')(error) && /BOARD_CONFIG/.test(error.message));
});

test('a local board named by BOARD_CONFIG whose file gives no folder is refused as bad-config, so members sharing the file share its folder', () => {
  for (const content of [{}, { adapter: 'local' }]) {
    const { readFile } = filesReader({ '/c/config.json': JSON.stringify(content) });
    assert.throws(() => readConfig(posix({ env: { BOARD_CONFIG: '/c/config.json', BOARD_STATE: STATE }, readFile })), (error) => refusedAs('bad-config')(error) && /folder/.test(error.message), JSON.stringify(content));
  }
});

test('a BOARD_STATE named by a relative path is made to name its folder from the root, as BOARD_CONFIG is', () => {
  assert.deepEqual(configFoundFromAnyFolder({ BOARD_CONFIG: '/c/config.json', BOARD_STATE: 'state' }, () => '/work/project'), { BOARD_CONFIG: '/c/config.json', BOARD_STATE: '/work/project/state' });
});

test('the folder a process runs in is not asked for where BOARD_CONFIG and BOARD_STATE are absolute or unset, so a command runs from a folder since removed', () => {
  const removed = () => assert.fail('the folder the process runs in was asked for');
  for (const env of [{ BOARD_CONFIG: '/c/config.json', BOARD_STATE: STATE }, { HOME: '/home/member' }]) {
    assert.equal(configFoundFromAnyFolder(env, removed), env, JSON.stringify(env));
  }
});

test('a relative BOARD_CONFIG or BOARD_STATE in a folder that cannot be read is refused as bad-config, naming the variable', () => {
  const removed = () => { throw Object.assign(new Error('ENOENT: no such file or directory, uv_cwd'), { code: 'ENOENT' }); };
  assert.throws(() => configFoundFromAnyFolder({ BOARD_CONFIG: '/c/config.json', BOARD_STATE: 'state' }, removed), (error) => refusedAs('bad-config')(error) && /BOARD_STATE/.test(error.message) && /uv_cwd/.test(error.message));
});
