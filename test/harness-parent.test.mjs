import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { harnessAbove, isWrapperShell, MOST_WRAPPERS, startedByTheHarness } from '../src/receiver/harness-parent.mjs';
import { processInProcFiles, processInPsLine } from '../src/harness-process.mjs';

const CLAUDE = 300;
const SHELL = 400;
const SECOND_SHELL = 500;

/** A host's processes, by id: each its parent and its arguments, as `readProcess` answers them. */
const processes = (table) => async (pid) => table[pid];

test('a shell given an operand after its options, the command of -c or a script, is a wrapper', () => {
  for (const args of [['/bin/sh', '-c', 'node receive.mjs'], ['dash', '-c', 'x'], ['bash', '-lc', 'x'], ['/bin/bash', 'hook.sh', 'Stop'], ['zsh', '-c', 'x'], ['bash', '-e', 'hook.sh']]) assert.equal(isWrapperShell(args), true, args.join(' '));
});

test("an interactive shell, one given only options and their values, and any other program, is not a wrapper", () => {
  for (const args of [['-zsh'], ['zsh'], ['bash', '-l'], ['bash', '--rcfile', 'x'], ['bash', '-O', 'extglob'], ['zsh', '-o', 'vi'], ['node', 'claude.mjs'], ['/usr/local/bin/claude', '-c'], []]) assert.equal(isWrapperShell(args), false, args.join(' '));
});

test("the harness process above a door is its parent where the parent wraps nothing, and the first process above every wrapper shell otherwise", async () => {
  const read = processes({
    [CLAUDE]: { ppid: 1, args: ['claude'] },
    [SHELL]: { ppid: CLAUDE, args: ['/bin/sh', '-c', 'node board-state.mjs'] },
    [SECOND_SHELL]: { ppid: SHELL, args: ['bash', 'hook.sh'] },
  });
  assert.deepEqual(await harnessAbove(CLAUDE, read), { harness: CLAUDE, wrappers: [] });
  assert.deepEqual(await harnessAbove(SHELL, read), { harness: CLAUDE, wrappers: [{ pid: SHELL, ppid: CLAUDE }] });
  assert.deepEqual(await harnessAbove(SECOND_SHELL, read), { harness: CLAUDE, wrappers: [{ pid: SECOND_SHELL, ppid: SHELL }, { pid: SHELL, ppid: CLAUDE }] });
});

test('a parent that cannot be read is the harness process itself, and the first process above a wrapper shell is a harness like any other', async () => {
  assert.deepEqual(await harnessAbove(SHELL, processes({})), { harness: SHELL, wrappers: [] });
  assert.deepEqual(await harnessAbove(SHELL, processes({ [SHELL]: { ppid: 1, args: ['sh', '-c', 'x'] }, 1: { ppid: 0, args: ['claude'] } })), { harness: 1, wrappers: [{ pid: SHELL, ppid: 1 }] });
});

test('a process table whose wrapper shells are each other\'s parent is looked through for at most MOST_WRAPPERS of them', async () => {
  const looping = processes({ [SHELL]: { ppid: SECOND_SHELL, args: ['sh', '-c', 'x'] }, [SECOND_SHELL]: { ppid: SHELL, args: ['sh', '-c', 'y'] } });
  const { harness, wrappers } = await harnessAbove(SHELL, looping);
  assert.deepEqual([wrappers.length, harness], [MOST_WRAPPERS, MOST_WRAPPERS % 2 === 0 ? SHELL : SECOND_SHELL]);
});

test("a Linux process's parent and arguments are read from its stat and its cmdline", () => {
  assert.deepEqual(processInProcFiles('4242 (a (strange) name) S 300 4242 1 0', '/bin/sh\0-c\0node x.mjs\0'), { ppid: 300, args: ['/bin/sh', '-c', 'node x.mjs'] });
  assert.equal(processInProcFiles(undefined, undefined), undefined);
});

test("a macOS process's parent and arguments are read from ps's line, its arguments split at spaces", () => {
  assert.deepEqual(processInPsLine('  300 /bin/sh -c node x.mjs\n'), { ppid: 300, args: ['/bin/sh', '-c', 'node', 'x.mjs'] });
  assert.equal(processInPsLine(''), undefined);
});

test('the process a harness started for a door is the outermost shell wrapping it, and the door itself where none does', () => {
  assert.equal(startedByTheHarness({ harness: 100, wrappers: [{ pid: 302, ppid: 301 }, { pid: 301, ppid: 100 }] }, 303), 301);
  assert.equal(startedByTheHarness({ harness: 100, wrappers: [] }, 303), 303);
});
