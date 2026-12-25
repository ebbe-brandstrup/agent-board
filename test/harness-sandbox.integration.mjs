import { describe, test, before, after } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { runProcess, startWatched } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { commandLine, sandboxProfile } from './support/values/command-line.mjs';

const newScratch = scratchFolders('board-harness-sandbox-');

/** An address off loopback that nothing answers, so a connection the sandbox let through would wait rather than reach anything. */
const OFF_LOOPBACK = '192.0.2.1';

/**
 * Tries one thing a harness might do and prints `ok`, or the code of the error it met: a read, a
 * write, an opening for reading that reads nothing, a connection to a host, to a loopback port or to a unix socket, or
 * running `ps`, as `argv[1]` and `argv[2]` name it.
 */
const PROBE = `
const [what, where] = process.argv.slice(1);
const fs = require('node:fs'), net = require('node:net'), { execFileSync } = require('node:child_process');
const done = (code) => { console.log(code); process.exit(0); };
const connected = (socket) => socket.on('connect', () => { socket.destroy(); done('ok'); }).on('error', (error) => done(error.code));
if (what === 'read') try { fs.readFileSync(where); done('ok'); } catch (error) { done(error.code); }
if (what === 'open') try { fs.closeSync(fs.openSync(where, 'r')); done('ok'); } catch (error) { done(error.code); }
if (what === 'write') try { fs.writeFileSync(where, 'x'); done('ok'); } catch (error) { done(error.code); }
if (what === 'host') { connected(net.connect({ host: where, port: 443 })); setTimeout(() => done('waited'), 2000); }
if (what === 'loopback') connected(net.connect({ host: '127.0.0.1', port: Number(where) }));
if (what === 'socket') connected(net.connect(where));
if (what === 'serve') net.createServer().on('error', (error) => done(error.code)).listen(0, '127.0.0.1', () => done('ok'));
if (what === 'ps') try { execFileSync('/bin/ps', ['-p', String(process.pid)], { stdio: 'ignore' }); done('ok'); } catch (error) { done(error.code ?? 'failed'); }
`;

/**
 * Looks up the system service named by `argv[1]` and prints `ok`, or `refused` with the code it met.
 * A lookup only finds the service, and sends it nothing, so a lookup the sandbox let through
 * changes nothing of the owner's.
 */
const SERVICE_LOOKUP = `
import ctypes, sys
system = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
port = ctypes.c_uint(0)
code = system.bootstrap_look_up(ctypes.c_uint.in_dll(system, 'bootstrap_port'), sys.argv[1].encode(), ctypes.byref(port))
print('ok' if code == 0 else f'refused {code}')
`;

/**
 * Opens a terminal of its own, writes to it and opens it again by its name, as a harness that runs
 * each command in a terminal does, and prints `ok`, or the code of the error it met.
 */
const OWN_TERMINAL = `
import os
try:
    _, terminal = os.openpty()
    os.write(terminal, b'x')
    os.close(os.open(os.ttyname(terminal), os.O_RDWR | os.O_NOCTTY))
    print('ok')
except OSError as error:
    print(error.errno == 1 and 'EPERM' or error.strerror)
`;

/** Opens a terminal of the test's own, as another window would hold one, prints its device's name and keeps it open until its input ends. */
const ANOTHER_TERMINAL = `
import os, sys
_, terminal = os.openpty()
print(os.ttyname(terminal), flush=True)
sys.stdin.read()
`;

describe("the sandbox a harness runs in refuses it the owner's home, every other terminal, every write and socket outside the test's folders, every host and loopback port but those it is given, every system service off its list, and runs ps", { skip: process.platform === 'darwin' ? false : `the sandbox is macOS's, not ${process.platform}'s` }, () => {
  /** The test's folder, whose folders' names are short because a unix socket's path is limited to 104 bytes on macOS. */
  let root;
  const servers = [];
  const terminalHolders = [];
  before(async () => {
    root = await realpath(await newScratch());
  });
  after(() => Promise.all([...servers.map((server) => new Promise((resolve) => server.close(resolve))), ...terminalHolders.map((holder) => holder.stop())]));

  const listening = async (socket) => {
    const server = createServer((connection) => connection.end());
    servers.push(server);
    await new Promise((resolve) => server.listen(socket, resolve));
    return socket;
  };
  /** A server of the test's own on a loopback port, resolving to its port. */
  const onLoopback = async () => {
    const server = createServer((connection) => connection.end());
    servers.push(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return server.address().port;
  };

  /** A terminal of the test's own, open in a process outside the sandbox until the case ends. */
  const anotherTerminal = async () => {
    const holder = await startWatched('/usr/bin/python3', ['-I', '-c', ANOTHER_TERMINAL], { env: {}, stdio: ['pipe', 'pipe', 'inherit'] });
    terminalHolders.push(holder);
    const [name] = await new Promise((resolve) => holder.child.stdout.once('data', (chunk) => resolve(String(chunk).split('\n'))));
    return name;
  };

  test('a program run under the profile is refused each of these, and reaches what is its own', async () => {
    const [home, own, elsewhere] = ['h', 'o', 'e'].map((name) => path.join(root, name));
    for (const folder of [home, own, elsewhere]) await mkdir(folder);
    await writeFile(path.join(home, 'login'), 'the owner\'s');
    const [given, notGiven] = [await onLoopback(), await onLoopback()];
    const confinement = sandboxProfile({ ownerHome: home, own: [own], readable: [path.dirname(process.execPath)], ports: [given] });
    const outcome = async (program, args) => {
      const line = commandLine({ program, args, environment: {}, confinement });
      const { stdout, stderr } = await runProcess('/bin/sh', ['-c', line], { env: {} });
      return stdout.trim() || stderr.trim();
    };
    const tried = (what, where = '') => outcome(process.execPath, ['-e', PROBE, what, where]);
    const lookedUp = (service) => outcome('/usr/bin/python3', ['-I', '-c', SERVICE_LOOKUP, service]);
    const outcomes = {
      'a read in the home': await tried('read', path.join(home, 'login')),
      'a write to another terminal': await tried('write', await anotherTerminal()),
      'reading another terminal': await tried('open', await anotherTerminal()),
      "a write outside the test's folders": await tried('write', path.join(elsewhere, 'written')),
      'a connection off loopback': await tried('host', OFF_LOOPBACK),
      'a loopback port the profile was not given': await tried('loopback', String(notGiven)),
      "a socket outside the test's folders": await tried('socket', await listening(path.join(elsewhere, 's'))),
      "the clipboard's service": await lookedUp('com.apple.pasteboard.1'),
      "the keychain's service": await lookedUp('com.apple.SecurityServer'),
      'running ps': await tried('ps'),
      "a write in the test's folder": await tried('write', path.join(own, 'written')),
      "a socket in the test's folder": await tried('socket', await listening(path.join(own, 's'))),
      'a loopback port the profile was given': await tried('loopback', String(given)),
      "the system log's service, on the list": await lookedUp('com.apple.logd'),
    };
    assert.deepEqual(outcomes, {
      'a read in the home': 'EPERM',
      'a write to another terminal': 'EPERM',
      'reading another terminal': 'EPERM',
      "a write outside the test's folders": 'EPERM',
      'a connection off loopback': 'EPERM',
      'a loopback port the profile was not given': 'EPERM',
      "a socket outside the test's folders": 'EPERM',
      "the clipboard's service": 'refused 1100',
      "the keychain's service": 'refused 1100',
      'running ps': 'ok',
      "a write in the test's folder": 'ok',
      "a socket in the test's folder": 'ok',
      'a loopback port the profile was given': 'ok',
      "the system log's service, on the list": 'ok',
    });
  });

  test("a harness whose row asks may serve on a loopback port and open terminals of its own, and still reads and writes no terminal it did not open; without the ask it may do neither", async () => {
    const own = path.join(root, 'w');
    await mkdir(own);
    const confinement = (allowances) => sandboxProfile({ ownerHome: path.join(root, 'h2'), own: [own], readable: [path.dirname(process.execPath)], ports: [], allowances });
    const outcome = async (allowances, program, args) => {
      const { stdout, stderr } = await runProcess('/bin/sh', ['-c', commandLine({ program, args, environment: {}, confinement: confinement(allowances) })], { env: {} });
      return stdout.trim() || stderr.trim();
    };
    const tried = (allowances) => async () => ({
      'serving on a loopback port': await outcome(allowances, process.execPath, ['-e', PROBE, 'serve']),
      'a terminal of its own': await outcome(allowances, '/usr/bin/python3', ['-I', '-c', OWN_TERMINAL]),
      'a write to another terminal': await outcome(allowances, process.execPath, ['-e', PROBE, 'write', await anotherTerminal()]),
      'reading another terminal': await outcome(allowances, process.execPath, ['-e', PROBE, 'open', await anotherTerminal()]),
    });
    assert.deepEqual(await tried(['servesOnLoopback', 'opensTerminals'])(), { 'serving on a loopback port': 'ok', 'a terminal of its own': 'ok', 'a write to another terminal': 'EPERM', 'reading another terminal': 'EPERM' });
    assert.deepEqual(await tried([])(), { 'serving on a loopback port': 'EPERM', 'a terminal of its own': 'EPERM', 'a write to another terminal': 'EPERM', 'reading another terminal': 'EPERM' });
  });
});
