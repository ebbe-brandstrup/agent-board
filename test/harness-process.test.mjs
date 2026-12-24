import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { harnessLives, harnessLivesGiven, hidesOtherUsersProcesses, observedInKernProc, observedInProcStat, processIdentity, startOf, startTimeOf } from '../src/harness-process.mjs';

const recorded = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const running = (startedAt) => ({ running: true, startedAt });

/** A table as `sysctl -b kern.proc` prints it: one 648-byte `kinfo_proc` per process, start time at 0, state at 36, pid at 40. */
function kernProcTable(processes) {
  const table = Buffer.alloc(648 * processes.length);
  processes.forEach(({ pid, seconds, microseconds, state = 2 }, index) => {
    const at = index * 648;
    table.writeBigInt64LE(BigInt(seconds), at);
    table.writeInt32LE(microseconds, at + 8);
    table.writeUInt8(state, at + 36);
    table.writeInt32LE(pid, at + 40);
  });
  return table;
}

test('a process with the recorded id and start time on the recorded host is alive', () => {
  assert.equal(harnessLivesGiven(recorded, { host: 'the-host', observed: running(recorded.startedAt) }), 'alive');
});

test('a process with the recorded id but another start time is gone', () => {
  assert.equal(harnessLivesGiven(recorded, { host: 'the-host', observed: running('1797064718.854809') }), 'gone');
});

test('no process with the recorded id is gone', () => {
  assert.equal(harnessLivesGiven(recorded, { host: 'the-host', observed: { running: false } }), 'gone');
});

test('a process on another host is unknown, whatever this host has under its id', () => {
  for (const observed of [running(recorded.startedAt), running('other'), { running: false }]) {
    assert.equal(harnessLivesGiven(recorded, { host: 'another-host', observed }), 'unknown', JSON.stringify(observed));
  }
});

test('a process whose start time this host cannot read is unknown', () => {
  assert.equal(harnessLivesGiven(recorded, { host: 'the-host', observed: { unreadable: 'no way to read a start time on this platform' } }), 'unknown');
});

test('no harness recorded is unknown', () => {
  assert.equal(harnessLivesGiven(undefined, { host: 'the-host', observed: { running: false } }), 'unknown');
});

test("a macOS process table gives a process's start time to the microsecond, as text", () => {
  const table = kernProcTable([{ pid: 1, seconds: 1797060000, microseconds: 5 }, { pid: 4242, seconds: 1797064718, microseconds: 853488 }]);
  assert.deepEqual(observedInKernProc(table, 4242, 1), running('1797064718.853488'));
  assert.deepEqual(observedInKernProc(table, 1, 1), running('1797060000.000005'));
});

test('a macOS process table without the id, or holding it as a zombie, has no such process running', () => {
  const table = kernProcTable([{ pid: 1, seconds: 1797060000, microseconds: 5 }, { pid: 4242, seconds: 1797064718, microseconds: 1, state: 5 }]);
  assert.deepEqual(observedInKernProc(table, 7, 1), { running: false });
  assert.deepEqual(observedInKernProc(table, 4242, 1), { running: false });
});

test('a macOS process table whose length is not a whole number of entries is unreadable', () => {
  assert.ok('unreadable' in observedInKernProc(Buffer.alloc(647), 1, 1));
});

test("a macOS process table that holds no entry for the reader's own process is unreadable, not a table without the id", () => {
  const table = kernProcTable([{ pid: 4242, seconds: 1797064718, microseconds: 1 }]);
  assert.ok('unreadable' in observedInKernProc(table, 7, 1));
  assert.ok('unreadable' in observedInKernProc(table, 4242, 1));
});

test("a Linux process's stat gives its start time in ticks since the boot, with the boot's id, as text", () => {
  const fields = (comm, state) => `4242 (${comm}) ${state} ${Array.from({ length: 18 }, (_, index) => index + 4).join(' ')} 987654 23 24 25`;
  assert.deepEqual(observedInProcStat(fields('node', 'S'), 'the-boot\n'), running('the-boot:987654'));
  assert.deepEqual(observedInProcStat(fields('a (strange) name', 'R'), 'the-boot'), running('the-boot:987654'));
  assert.deepEqual(observedInProcStat(fields('node', 'Z'), 'the-boot'), { running: false });
  assert.deepEqual(observedInProcStat(undefined, 'the-boot'), { running: false });
  assert.ok('unreadable' in observedInProcStat(undefined, 'the-boot', { othersHidden: true }));
  assert.ok('unreadable' in observedInProcStat('4242 (node) S 1 2', 'the-boot'));
});

test("a Linux /proc mounted to hide other users' processes is told from one that shows them", () => {
  const line = (options) => `22 28 0:21 / /proc rw,nosuid,nodev,noexec,relatime shared:13 - proc proc ${options}`;
  const other = '30 28 0:26 / /sys rw,nosuid - sysfs sysfs rw,hidepid=2';
  for (const hiding of ['rw,hidepid=2', 'rw,hidepid=invisible', 'rw,hidepid=4', 'rw,hidepid=ptraceable']) assert.equal(hidesOtherUsersProcesses(`${other}\n${line(hiding)}\n`), true, hiding);
  for (const showing of ['rw', 'rw,hidepid=0', 'rw,hidepid=1', 'rw,hidepid=noaccess']) assert.equal(hidesOtherUsersProcesses(`${other}\n${line(showing)}\n`), false, showing);
});

test('a host that cannot read its own name gives a process no identity, without reading the process, and reads no recorded process as its own', async () => {
  const nameless = { host: undefined, observe: async () => { throw new Error('the process was read with no host to name it by'); } };
  assert.equal(await processIdentity(4242, nameless), undefined);
  assert.equal(await harnessLives(recorded, nameless), 'unknown');
  assert.equal(await harnessLives({ ...recorded, host: undefined }, nameless), 'unknown');
});

test('a host that cannot read a process id gives it no identity, and a host other than the recorded one never reads the id', async () => {
  const cannotRead = { host: 'the-host', observe: async () => ({ unreadable: 'no way here' }) };
  assert.equal(await processIdentity(4242, cannotRead), undefined);
  const neverAsked = { host: 'another-host', observe: async () => { throw new Error('the id was read on another host'); } };
  assert.equal(await harnessLives(recorded, neverAsked), 'unknown');
  assert.equal(await harnessLives(undefined, neverAsked), 'unknown');
});

test("a macOS start time is the time the process started, in whole milliseconds since the epoch", () => {
  assert.equal(startTimeOf('1797968924.408633', {}), 1797968924408);
  assert.equal(startTimeOf('1797968924.000999', {}), 1797968924000);
});

const BOOT = '8f2c6a2e-1111-4222-8333-944455556666';
/** What Linux's `/proc/stat` holds, trimmed: its `btime` line is when the host booted, in seconds since the epoch. */
const BOOT_STAT = 'cpu  1 2 3 4\nintr 5\nctxt 6\nbtime 1797968774\nprocesses 7\n';

test("a Linux start time is the time the host booted, as the kernel gives it, and the process's ticks since the boot", () => {
  assert.equal(startTimeOf(`${BOOT}:12345`, { bootStat: BOOT_STAT }), 1797968774000 + 123_450);
});

test("two Linux processes' starts are ordered as their ticks are, one tick apart being 10 ms apart", () => {
  assert.equal(startTimeOf(`${BOOT}:12346`, { bootStat: BOOT_STAT }) - startTimeOf(`${BOOT}:12345`, { bootStat: BOOT_STAT }), 10);
});

test('a Linux start time without the time the host booted, or a start time in neither form, gives no time', () => {
  assert.deepEqual([startTimeOf(`${BOOT}:12345`, {}), startTimeOf(`${BOOT}:12345`, { bootStat: 'cpu 1\n' }), startTimeOf('yesterday', { bootStat: BOOT_STAT })], [undefined, undefined, undefined]);
});

test("a process's start is the time its host reads for that process, in either platform's form, and the time now where the host cannot read it", async () => {
  const now = () => 1797968999000;
  const starts = { 4242: '1797968924.408633', 4243: `${BOOT}:12345` };
  const reads = { host: 'the-host', observe: async (pid) => (pid in starts ? { running: true, startedAt: starts[pid] } : { running: false }), bootStat: async () => BOOT_STAT };
  const cannotRead = { host: 'the-host', observe: async () => ({ unreadable: 'no way here' }), bootStat: async () => undefined };
  assert.deepEqual(
    [await startOf(4242, now, reads), await startOf(4243, now, reads), await startOf(4244, now, reads), await startOf(4242, now, cannotRead)],
    [1797968924408, 1797968774000 + 123_450, 1797968999000, 1797968999000],
  );
});
