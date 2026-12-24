import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { hostIdentity, isSameHost, keptOnceKnown, linuxMachineIdOf, macMachineIdOf, platformUuidIn } from '../src/host-identity.mjs';
import { isSameProcess } from '../src/process-identity.mjs';

const MACHINE = '4c4c4544-0032-3910-8030-b4c04f4e3732';
const IOREG = `+-o J316sAP  <class IOPlatformExpertDevice, id 0x100000215, registered, matched, active, busy 0 (21 ms), retain 39>
    {
      "IOPlatformSerialNumber" = "C02ZZ0ZZZZZZ"
      "IOPlatformUUID" = "${MACHINE.toUpperCase()}"
    }
`;

test('one process read under two names of its machine is one process, as the host is named by the machine\'s id', () => {
  const [before, after] = ['MacBook-Pro.local', 'MacBook-Pro-2.local'].map((hostname) => hostIdentity({ machineId: MACHINE, hostname }));
  assert.equal(before, after);
  assert.ok(isSameProcess({ host: before, pid: 4242, startedAt: '1765000000.000001' }, { host: after, pid: 4242, startedAt: '1765000000.000001' }));
});

test("a host is named apart from another machine, another pid namespace of one machine, and a machine with no id by its hostname alone", () => {
  const named = [
    hostIdentity({ machineId: MACHINE, hostname: 'h' }),
    hostIdentity({ machineId: 'another-machine', hostname: 'h' }),
    hostIdentity({ machineId: MACHINE, hostname: 'h', pidNamespace: 'pid:[4026532571]' }),
    hostIdentity({ machineId: MACHINE, hostname: 'h', pidNamespace: 'pid:[4026532705]' }),
    hostIdentity({ hostname: 'a-container' }),
    hostIdentity({ hostname: 'another-container' }),
  ];
  assert.equal(new Set(named).size, named.length);
  assert.equal(hostIdentity({ hostname: 'a-container', pidNamespace: 'pid:[1]' }), hostIdentity({ machineId: '', hostname: 'a-container', pidNamespace: 'pid:[1]' }));
});

test("a host's name tells the board's other members nothing of the machine: neither its id nor its hostname is in it", () => {
  const named = hostIdentity({ machineId: MACHINE, hostname: 'MacBook-Pro.local' });
  assert.match(named, /^[0-9a-f]{32}$/);
  assert.ok(!named.includes(MACHINE.slice(0, 8)) && !named.includes('MacBook'));
});

test("macOS's platform id is read from ioreg's IOPlatformExpertDevice, and none where the text holds none", () => {
  assert.deepEqual([platformUuidIn(IOREG), platformUuidIn('no device here')], [MACHINE.toUpperCase(), undefined]);
});

test('a machine id or pid namespace whose read failed gives no host, never one named by the hostname', () => {
  const failed = { unreadable: 'the read failed' };
  assert.deepEqual([hostIdentity({ machineId: failed, hostname: 'h' }), hostIdentity({ machineId: MACHINE, hostname: 'h', pidNamespace: failed })], [undefined, undefined]);
});

test("macOS always has a machine id, so ioreg giving none, or not running, is a failed read", () => {
  assert.equal(macMachineIdOf(IOREG), MACHINE.toUpperCase());
  for (const text of [undefined, '', 'no device here']) assert.ok(typeof macMachineIdOf(text) === 'object', String(text));
});

test("a Linux machine whose /etc/machine-id is missing or empty has no id, so its hostname names it, and any other failed read of the file is unreadable", () => {
  assert.deepEqual([linuxMachineIdOf({ text: `${MACHINE}\n` }), linuxMachineIdOf({ text: '\n' }), linuxMachineIdOf({ code: 'ENOENT' })], [MACHINE, undefined, undefined]);
  for (const code of ['EACCES', 'EIO', 'EMFILE']) assert.ok(typeof linuxMachineIdOf({ code }) === 'object', code);
});

test('a host is read again at each use while it cannot be read, and kept once it is', () => {
  const answers = [undefined, undefined, 'the-host', 'another-host'];
  let reads = 0;
  const host = keptOnceKnown(() => answers[reads++]);
  assert.deepEqual([host(), host(), host(), host(), reads], [undefined, undefined, 'the-host', 'the-host', 3]);
});

test('two hosts are one only where both are named and equal: a missing host is never the same as another, missing or not', () => {
  assert.deepEqual([isSameHost('h', 'h'), isSameHost('h', 'g'), isSameHost(undefined, undefined), isSameHost(undefined, 'h'), isSameHost('h', undefined)], [true, false, false, false, false]);
});
