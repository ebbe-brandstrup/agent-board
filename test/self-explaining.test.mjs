import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { notingTheVersion, VERSION_NOTED } from '../src/answer-version.mjs';
import { runCommand, runSingleCommand } from '../src/command.mjs';
import { Command, commandTable } from '../src/contract.mjs';
import { formOf, requiresSomething } from '../src/forms.mjs';
import { BoardId } from '../src/ids.mjs';
import { READ, RECEIVE, STATE } from '../src/receiver/commands.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SUBCOMMANDS } from '../src/subcommands.mjs';

const STAND_IN = Object.freeze({
  form: '--as <id> [--timeout <ms>] <text>',
  does: 'Stands in for a command.',
  prints: '{ "stood": true }',
  refuses: { 'too-tired': 'it cannot stand' },
  run: async () => ({ stood: true }),
});
const GIVEN = ['--as', 'run/critic', 'hello'];

/** What a command reaches where reaching anything fails the case: its contract is told without a board. */
const REACHES_NOTHING = new Proxy({}, { get: (_, name) => assert.fail(`the command reached for ${String(name)}`) });

/** A value each placeholder of a form takes. */
const VALUES = { id: 'run/critic', ms: '5', msg: '01ARYZ6S41TSV4RRFFQ69G5FAV', text: 'hello', name: 'a-name', thread: '01ARYZ6S41TSV4RRFFQ69G5FAV', into: 'new', ask: 'new' };

/** The arguments of an invocation of `form` with everything it requires but its `left`th requirement. */
function argumentsWithout(form, left) {
  const required = [
    ...form.options.filter((option) => option.required).map(({ name, kind }) => [`--${name}`, VALUES[kind]]),
    ...form.positionals.map((kind) => [VALUES[kind]]),
  ];
  return required.filter((_, index) => index !== left).flat();
}

const requirementsOf = (form) => form.options.filter(({ required }) => required).length + form.positionals.length;

/** What `board` prints for `args`, which ask for a contract: its exit status, and the contract without the version it carries as every value does. */
async function contractPrinted(args) {
  const { exitCode, value: { version: _, ...contract } } = await runCommand(args, REACHES_NOTHING);
  return { exitCode, contract };
}

function assertWholeContract(contract, usage, message) {
  assert.deepEqual(Object.keys(contract), ['usage', 'does', 'prints', 'refuses'], message);
  assert.equal(contract.usage, usage, message);
  for (const text of [contract.does, contract.prints, ...Object.values(contract.refuses)]) assert.match(text, /\S/, message);
  assert.ok('bad-invocation' in contract.refuses, message);
}

for (const [name, command] of Object.entries(SUBCOMMANDS)) {
  test(`A33 board ${name} --help prints its usage, what it does, prints and refuses, exit 0`, async () => {
    const { exitCode, contract } = await contractPrinted([name, '--help']);
    assert.equal(exitCode, 0);
    assertWholeContract(contract, ['board', name, command.arguments].filter(Boolean).join(' '), name);
  });

  if (requiresSomething(command.form)) {
    test(`A33 board ${name}, whose form requires something, prints with no arguments what --help prints and exits 2`, async () => {
      const { value } = await runCommand([name, '--help'], REACHES_NOTHING);
      assert.deepEqual(await runCommand([name], REACHES_NOTHING), { exitCode: 2, value });
    });
  }

  if (requirementsOf(command.form) > 1) {
    test(`A33 board ${name} missing any one argument it requires is refused bad-invocation, exit 2, with its contract beside why`, async () => {
      const { contract } = await contractPrinted([name, '--help']);
      for (let left = 0; left < requirementsOf(command.form); left += 1) {
        const { exitCode, value } = await runCommand([name, ...argumentsWithout(command.form, left)], REACHES_NOTHING);
        assert.deepEqual([exitCode, value.refused, value.contract], [2, 'bad-invocation', contract], `without requirement ${left}`);
        assert.match(value.why, new RegExp(`^board ${name}: needs `));
      }
    });
  }
}

test('A33 board --help prints its own contract and names every subcommand with its arguments and what it does; with no arguments board prints the same and exits 2', async () => {
  const { exitCode, contract } = await contractPrinted(['--help']);
  const { subcommands, ...own } = contract;
  assert.equal(exitCode, 0);
  assertWholeContract(own, 'board <subcommand> [arguments]');
  assert.deepEqual(subcommands, Object.fromEntries(Object.entries(SUBCOMMANDS).map(([name, command]) => [name, { arguments: command.arguments, does: command.does }])));
  assert.deepEqual(await contractPrinted([]), { exitCode: 2, contract });
});

test('V3: board --help says what the version of its answers is, when it rises and how a program reads it, and every subcommand says that its answers carry it, one added to the table included', async () => {
  const { contract } = await contractPrinted(['--help']);
  for (const part of [
    /carries "version", a whole number/,
    /rises when [^.]*a field is taken away, renamed, left out at times where it was always given, or changes type or meaning/,
    /rises when [^.]*a field with a closed set of values \(a thread's `kind`, a member's `state`, `queued`, `verifiedBy`, `filedBy`\) gets a new one/,
    /rises when [^.]*a subcommand, an option or a refusal's code is renamed or taken away/,
    /stays when something is only added\./,
    /compares it for equality with the number it was written for/,
    /ignores a field it does not know/,
    /takes a refusal's code it does not know as a refusal\.$/,
  ]) assert.match(contract.prints, part);
  for (const name of Object.keys(SUBCOMMANDS)) {
    const { contract: { prints } } = await contractPrinted([name, '--help']);
    assert.ok(prints.endsWith(` ${VERSION_NOTED}`), `${name}: ${prints}`);
  }
  assert.match(VERSION_NOTED, /carries `version`, which `board --help` explains/);
  assert.equal(commandTable(notingTheVersion({ stood: STAND_IN })).stood.contract('board stood').prints, '{ "stood": true } Each value carries `version`, which `board --help` explains.');
});

test('I1, I2: board post --help says what form --id takes, with an example the board takes', async () => {
  const { value: { does } } = await runCommand(['post', '--help'], REACHES_NOTHING);
  const [, example] = /for example ([0-9A-Z]+)/.exec(does) ?? [];
  assert.equal(BoardId.parse(example).toString(), example);
  assert.match(does, /a ULID in capitals: 26 characters, the digits and the letters A to Z without I, L, O and U, the first no higher than 7/);
  for (const wrong of [...'ILOU'].map((letter) => example.slice(0, -1) + letter).concat(`8${example.slice(1)}`, example.slice(1), example.toLowerCase())) {
    assert.throws(() => BoardId.parse(wrong), (error) => error.code === 'bad-record', wrong);
  }
});

test('A33 an unknown subcommand is refused bad-invocation with what board --help prints beside why', async () => {
  const { contract } = await contractPrinted(['--help']);
  for (const name of ['shout', 'constructor']) {
    assert.deepEqual(await runCommand([name, 'run/critic'], REACHES_NOTHING), { exitCode: 2, value: { version: 1, refused: 'bad-invocation', why: `board has no subcommand "${name}"`, contract } });
  }
});

for (const missing of ['does', 'prints', 'refuses']) {
  test(`A33 a command added to the table without what it ${missing} is refused as the table is made`, () => {
    const { [missing]: _left, ...without } = STAND_IN;
    assert.throws(() => commandTable({ stood: STAND_IN, added: without }), new RegExp(`${missing}`));
    const empty = missing === 'refuses' ? {} : ' ';
    assert.throws(() => commandTable({ added: { ...STAND_IN, [missing]: empty } }), new RegExp(`${missing}`));
  });
}

test('a refusal said with no reason is refused as the command is made', () => {
  assert.throws(() => new Command({ ...STAND_IN, refuses: { 'too-tired': '' } }), /too-tired/);
});

test('a form that requires nothing runs when it is run with no arguments', async () => {
  const command = new Command({ ...STAND_IN, form: '[--timeout <ms>]' });
  assert.deepEqual(await runSingleCommand('stand-in', command, [], {}), { exitCode: 0, value: { stood: true } });
});

test('a form requires something where it has a required option or a positional, and nothing where all it takes is optional', () => {
  assert.deepEqual(['--as <id>', '<msg>', '[--watch <ms>] --as <id>', '', '[--watch <ms>] [--loud]'].map((form) => requiresSomething(formOf(form))), [true, true, true, false, false]);
});

test('a contract says what every command of its form refuses besides its own: a bad invocation, any other fault, and a malformed member id where it takes one, each in the words of its own where it has them', () => {
  const refusals = (form) => Object.keys(new Command({ ...STAND_IN, form }).contract('stand-in').refuses);
  assert.deepEqual(refusals('--as <id>'), ['too-tired', 'bad-member', 'bad-invocation', 'board-failed']);
  assert.deepEqual(refusals('<text>'), ['too-tired', 'bad-invocation', 'board-failed']);
  const own = new Command({ ...STAND_IN, refuses: { 'bad-invocation': 'in its own words' } }).contract('stand-in').refuses;
  assert.equal(own['bad-invocation'], 'in its own words');
});

test('--help is answered wherever it stands among the arguments, and after -- it is text like any other', async () => {
  const command = new Command({ ...STAND_IN, run: async ({ text }) => ({ text }) });
  const help = { exitCode: 0, value: command.contract('stand-in') };
  assert.deepEqual(await runSingleCommand('stand-in', command, ['--as', 'run/critic', '--help'], REACHES_NOTHING), help);
  assert.deepEqual(await runSingleCommand('stand-in', command, ['--as', 'run/critic', '--', '--help'], {}), { exitCode: 0, value: { text: '--help' } });
});

test('a bad invocation found only as the command runs carries the contract too, and any other refusal does not', async () => {
  const refusing = (code) => new Command({ ...STAND_IN, run: async () => { throw new BoardRefusal(code, 'no'); } });
  const bad = await runSingleCommand('stand-in', refusing('bad-invocation'), GIVEN, {});
  assert.deepEqual(bad, { exitCode: 2, value: { refused: 'bad-invocation', why: 'stand-in: no', contract: refusing('x').contract('stand-in') } });
  assert.deepEqual(await runSingleCommand('stand-in', refusing('too-tired'), GIVEN, {}), { exitCode: 1, value: { refused: 'too-tired', why: 'no' } });
});

test("A33 a door leaves its standard output to its harness and never exits 2: on standard error it prints its contract for --help and a bare run, its reason with the contract for a bad invocation, and for any other refusal the reason alone", async () => {
  const door = new Command({ ...STAND_IN, forHarness: true, run: async () => { throw new BoardRefusal('too-tired', 'no'); } });
  const contract = JSON.stringify(door.contract('door'));
  const printed = async (args) => {
    const { exitCode, stdout, stderr } = await runSingleCommand('door', door, args, {});
    return { exitCode, stdout, stderr };
  };
  assert.deepEqual(await printed(['--help']), { exitCode: 0, stdout: '', stderr: `${contract}\n` });
  assert.deepEqual(await printed([]), { exitCode: 1, stdout: '', stderr: `${contract}\n` });
  assert.deepEqual(await printed(['hello']), { exitCode: 1, stdout: '', stderr: `door: bad-invocation: needs --as\n${contract}\n` });
  assert.deepEqual(await printed(GIVEN), { exitCode: 1, stdout: '', stderr: 'door: too-tired: no\n' });
});

test("a door's own answer is printed as its run gives it", async () => {
  const door = new Command({ ...STAND_IN, forHarness: true });
  assert.deepEqual(await runSingleCommand('door', door, GIVEN, {}), { exitCode: 0, value: { stood: true } });
});

test('each door names the refusals of any command that acts as a member, and board-read those of a request it leaves the forwarder', () => {
  const refusals = (command) => Object.keys(command.contract('door').refuses);
  for (const door of [RECEIVE, READ, STATE]) {
    for (const code of [...Object.keys(SUBCOMMANDS.listen.refuses), 'board-failed']) assert.ok(refusals(door).includes(code), code);
  }
  assert.ok(refusals(READ).includes('outbox-full'));
});
