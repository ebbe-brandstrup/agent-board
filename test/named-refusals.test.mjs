import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runCommand, runSingleCommand } from '../src/command.mjs';
import { Command } from '../src/contract.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { helpArgsFor, isAccountedFor } from './support/values/named-refusals.mjs';

/** What a run printed and how it ended, as its process would show it, from what the command's runner answered. */
const endedAs = ({ exitCode, value, stdout = `${JSON.stringify(value)}\n`, stderr = '' }) => ({ status: exitCode, stdout, stderr });

/** How a stand-in command, a door where `forHarness`, answers `args` where it refuses with `code`, and what its `--help` prints. */
async function refusing(code, { forHarness = false, args = ['a'] } = {}) {
  const command = new Command({ form: '<text>', does: 'Refuses.', prints: 'nothing', refuses: { 'too-tired': 'it cannot stand' }, forHarness, run: async () => { throw new BoardRefusal(code, 'no'); } });
  const [ended, help] = [await runSingleCommand('stand-in', command, args, {}), await runSingleCommand('stand-in', command, ['--help'], {})].map(endedAs);
  return { ended, help };
}
const accounted = ({ ended, help }) => isAccountedFor('stand-in', ended, help);

for (const forHarness of [false, true]) {
  const kind = forHarness ? 'door' : 'command';

  test(`a ${kind}'s refusal is accounted for where its contract names the code, and not where it does not`, async () => {
    assert.equal(accounted(await refusing('too-tired', { forHarness })), true);
    assert.equal(accounted(await refusing('too-large', { forHarness })), false);
  });

  test(`a ${kind}'s bad invocation, and its contract printed for a run with no arguments, are accounted for`, async () => {
    assert.equal(accounted(await refusing('too-tired', { forHarness, args: ['a', 'b'] })), true);
    assert.equal(accounted(await refusing('too-tired', { forHarness, args: [] })), true);
  });

  test(`a ${kind} that fails printing nothing its runner writes, as one that crashed, is not accounted for`, async () => {
    const { help } = await refusing('too-tired', { forHarness });
    for (const status of [1, 2, 7]) {
      for (const printed of ['', 'Error: a crash\n', '{"stood":true}\n', 'null\n']) assert.equal(isAccountedFor('stand-in', { status, stdout: printed, stderr: printed }, help), false, `${status} ${printed}`);
    }
  });
}

test("a refusal in another command's name, or in a form its runner does not write, is not accounted for", async () => {
  const { help } = await refusing('too-tired', { forHarness: true });
  for (const stderr of ['another: too-tired: no\n', 'stand-in too-tired no\n']) assert.equal(isAccountedFor('stand-in', { status: 1, stdout: '', stderr }, help), false, stderr);
});

test("no refusal is accounted for where the command's --help prints no contract", async () => {
  const { ended } = await refusing('too-tired');
  for (const help of [{ status: 0, stdout: '', stderr: '' }, { status: 1, stdout: 'Error\n', stderr: '' }]) assert.equal(isAccountedFor('stand-in', ended, help), false);
});

test('a run that succeeded or that a signal ended is accounted for, and a door that exits 2 only where it answered why it ended', async () => {
  const { help } = await refusing('too-tired', { forHarness: true });
  for (const status of [0, null]) assert.equal(isAccountedFor('stand-in', { status, stdout: '', stderr: '' }, help), true);
  const handedOver = { status: 2, stdout: '{"ended":"handed-over"}\n', stderr: 'Message m from run/builder\n' };
  assert.equal(isAccountedFor('stand-in', handedOver, help), true);
  assert.equal(isAccountedFor('stand-in', { ...handedOver, status: 1 }, help), false);
  assert.equal(isAccountedFor('stand-in', handedOver, (await refusing('too-tired')).help), false);
});

test("board's refusals are held to the contract of the subcommand run, and an unknown subcommand's to board's own", async () => {
  const run = async (args) => endedAs(await runCommand(args, { port: async () => { throw new BoardRefusal('too-large', 'no'); } }));
  for (const [args, named] of [[['present', 'run/critic'], false], [['post', '--from', 'run/critic', '--to', 'run/critic', 'x'], true], [['shout'], true], [[], true]]) {
    assert.equal(isAccountedFor('board', await run(args), await run(helpArgsFor('board', args))), named, args.join(' '));
  }
});
