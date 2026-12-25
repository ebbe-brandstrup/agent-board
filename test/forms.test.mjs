import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { formOf, argumentsFor } from '../src/forms.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const post = formOf('--from <id> --to <id> [--id <msg>] [--reply-to <msg>] <text>');
const read = formOf('<msg> --as <id>');
const listen = formOf('--as <id> [--timeout <ms>]');
const M1 = '01ARYZ6S41TSV4RRFFQ69G5FAV';

test('a form reads its options and positionals, member ids as values and names in camel case', () => {
  const values = argumentsFor(post, ['--from', 'run/builder', '--to', 'run/critic', '--id', M1, '--reply-to', M1, 'hello']);
  assert.ok(values.from.equals(MemberId.parse('run/builder')));
  assert.ok(values.to.equals(MemberId.parse('run/critic')));
  assert.ok(values.replyTo.equals(BoardId.parse(M1)));
  assert.ok(values.id.equals(BoardId.parse(M1)));
  assert.equal(values.text, 'hello');
});

test('an optional option left out is absent', () => {
  const values = argumentsFor(post, ['--from', 'a', '--to', 'b', 'hi']);
  assert.equal(values.replyTo, undefined);
  assert.equal(values.id, undefined);
});

test('a lone - is a positional', () => {
  assert.equal(argumentsFor(post, ['--from', 'a', '--to', 'b', '-']).text, '-');
});

test('a positional may come before the options', () => {
  const values = argumentsFor(read, [M1, '--as', 'run/critic']);
  assert.ok(values.msg.equals(BoardId.parse(M1)));
  assert.ok(values.as.equals(MemberId.parse('run/critic')));
});

test('milliseconds are read as a whole number', () => {
  const { timeout: some } = argumentsFor(listen, ['--as', 'a', '--timeout', '250']);
  const { timeout: none } = argumentsFor(listen, ['--as', 'a', '--timeout', '0']);
  assert.deepEqual([some, none], [250, 0]);
});

for (const [name, args] of [
  ['a missing required option', ['--to', 'b', 'hi']],
  ['a missing positional', ['--from', 'a', '--to', 'b']],
  ['an extra positional', ['--from', 'a', '--to', 'b', 'hi', 'there']],
  ['an unknown option', ['--from', 'a', '--to', 'b', '--loud', 'hi']],
  ['an option without its value', ['--to', 'b', 'hi', '--from']],
]) {
  test(`${name} is a bad invocation`, () => {
    assert.throws(() => argumentsFor(post, args), refusedAs('bad-invocation'));
  });
}

for (const timeout of ['soon', '-1', '1.5', '']) {
  test(`milliseconds that are not a whole number are a bad invocation: ${JSON.stringify(timeout)}`, () => {
    assert.throws(() => argumentsFor(listen, ['--as', 'a', '--timeout', timeout]), refusedAs('bad-invocation'));
  });
}

for (const args of [['--from', 'a.b', '--to', 'b', 'hi'], ['--from', 'a', '--to', 'b c', 'hi']]) {
  test(`a malformed member id is refused as bad-member: ${args.join(' ')}`, () => {
    assert.throws(() => argumentsFor(post, args), refusedAs('bad-member'));
  });
}

test('a positional member id is read as a member id', () => {
  assert.throws(() => argumentsFor(formOf('<id>'), ['a//b']), refusedAs('bad-member'));
  assert.ok(argumentsFor(formOf('<id>'), ['studio/agent-board/critic']).id.equals(MemberId.parse('studio/agent-board/critic')));
});

test('a form naming a placeholder no kind of value has is refused when it is made', () => {
  assert.throws(() => formOf('--as <who>'), /no kind of value/);
});

for (const args of [['m1', '--as', 'run/critic'], [`8${M1.slice(1)}`, '--as', 'run/critic']]) {
  test(`a message id that is not a board id is a bad invocation: ${args[0]}`, () => {
    assert.throws(() => argumentsFor(read, args), (error) => refusedAs('bad-invocation')(error) && /ULID/.test(error.message));
  });
}

test('a name is read as the text it is, and an empty name is a bad invocation', () => {
  const receive = formOf('--as <id> --harness <name> [--session <name>]');
  const values = argumentsFor(receive, ['--as', 'run/critic', '--harness', 'codex', '--session', '019a-thread']);
  assert.deepEqual([values.harness, values.session], ['codex', '019a-thread']);
  assert.throws(() => argumentsFor(receive, ['--as', 'run/critic', '--harness', '']), refusedAs('bad-invocation'));
});

const watching = formOf('[--harness-process <process>]');
const IDENTITY = { host: 'the-host', pid: 4242, startedAt: '1765000000.000001' };

test("a process is read as a harness process's identity, its host, process id and start time, as JSON", () => {
  assert.deepEqual(argumentsFor(watching, ['--harness-process', JSON.stringify(IDENTITY)]).harnessProcess, IDENTITY);
});

for (const [name, text] of [['text that is not JSON', 'the-host:4242'], ['JSON without a start time', JSON.stringify({ host: 'the-host', pid: 4242 })], ['a process id of 0', JSON.stringify({ ...IDENTITY, pid: 0 })]]) {
  test(`a process given as ${name} is a bad invocation`, () => {
    assert.throws(() => argumentsFor(watching, ['--harness-process', text]), refusedAs('bad-invocation'));
  });
}

const handAgain = formOf('[--hand-again <msgs>]');
const M2 = '01ARYZ6S41TSV4RRFFQ69G5FAW';

test("messages are read as board ids, separated by commas, each once and in the order given", () => {
  assert.deepEqual(argumentsFor(handAgain, ['--hand-again', `${M2},${M1},${M2}`]).handAgain.map(String), [M2, M1]);
});

for (const [name, text] of [['no id', ''], ['an id that is not a board id', `${M1},not-an-id`], ['an empty place between commas', `${M1},,${M2}`]]) {
  test(`messages given as ${name} are a bad invocation`, () => {
    assert.throws(() => argumentsFor(handAgain, ['--hand-again', text]), refusedAs('bad-invocation'));
  });
}
