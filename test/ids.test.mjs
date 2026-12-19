import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { ulid, BoardId, requireBoardId, parseRecordId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';

const zeros = new Uint8Array(10);
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const CANONICAL = '01ARYZ6S41TSV4RRFFQ69G5FAV';

test('a ULID writes its time in its first ten characters, as the ULID specification encodes it', () => {
  assert.equal(ulid(1469918176385, zeros), '01ARYZ6S410000000000000000');
});

test('a ULID writes its random source in its last sixteen characters', () => {
  assert.equal(ulid(0, new Uint8Array(10).fill(0xff)), '0000000000ZZZZZZZZZZZZZZZZ');
  assert.equal(ulid(0, Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0x1f)), `${'0'.repeat(25)}Z`);
});

test('ids made at later times order later as text', () => {
  assert.ok(ulid(1000, new Uint8Array(10).fill(0xff)) < ulid(1001, zeros));
});

for (const time of [-1, 2 ** 48, 1.5, Number.NaN]) {
  test(`a time a ULID cannot hold is refused: ${time}`, () => {
    assert.throws(() => ulid(time, zeros), RangeError);
  });
}

test('a random source of other than ten bytes is refused', () => {
  assert.throws(() => ulid(0, new Uint8Array(9)), RangeError);
});

test('a board id is a ULID in its canonical form, and reads back as the same text', () => {
  const id = BoardId.parse(CANONICAL);
  assert.equal(id.toString(), CANONICAL);
  assert.equal(JSON.stringify({ id }), `{"id":"${CANONICAL}"}`);
  assert.ok(id.equals(BoardId.parse(CANONICAL)));
  assert.ok(!id.equals(CANONICAL));
});

for (const text of ['01ARYZ6S41TSV4RRFFQ69G5FA', '01aryz6s41tsv4rrffq69g5fav', '01ARYZ6S41TSV4RRFFQ69G5FAU', 'm1', '', 7, undefined]) {
  test(`text that is not a canonical ULID is refused as a board id with bad-record: ${JSON.stringify(text)}`, () => {
    assert.throws(() => BoardId.parse(text), refusedAs('bad-record'));
  });
}

test("a board id's first character is 0 to 7, the largest a 48-bit time writes", () => {
  assert.ok(BoardId.parse(`7${CANONICAL.slice(1)}`));
  for (const first of ['8', '9', 'A', 'Z']) assert.throws(() => BoardId.parse(`${first}${CANONICAL.slice(1)}`), refusedAs('bad-record'), first);
});

test('a thousand fresh board ids are distinct', () => {
  const ids = Array.from({ length: 1000 }, () => BoardId.fresh(systemClock).toString());
  assert.equal(new Set(ids).size, 1000);
  assert.ok(ids.every((text) => BoardId.parse(text).toString() === text));
});

test('a board id value is required where one is taken, and text is refused', () => {
  const id = BoardId.parse(CANONICAL);
  assert.equal(requireBoardId(id), id);
  assert.throws(() => requireBoardId(CANONICAL), refusedAs('bad-record'));
});

test("a fact's id is its message's id and its kind, and reads back as both", () => {
  const id = BoardId.parse(CANONICAL);
  assert.equal(id.factId('read'), `${CANONICAL}.read`);
  const parsed = parseRecordId(id.factId('read'));
  assert.ok(parsed.message.equals(id));
  assert.equal(parsed.fact, 'read');
});

test("a post's record id is its board id alone", () => {
  const parsed = parseRecordId(CANONICAL);
  assert.ok(parsed.message.equals(BoardId.parse(CANONICAL)));
  assert.equal(parsed.fact, undefined);
});

for (const text of [`${CANONICAL}.`, `${CANONICAL}.Read`, `${CANONICAL}.read.again`, `${CANONICAL}/read`, 'notes', `.${CANONICAL}`]) {
  test(`a record id of neither form is refused as bad-record: ${text}`, () => {
    assert.throws(() => parseRecordId(text), refusedAs('bad-record'));
  });
}

test("a board id's 128 bits are written as 32 hexadecimal digits, as the ULID specification decodes it", () => {
  assert.equal(BoardId.parse('00000000000000000000000001').hex(), `${'0'.repeat(31)}1`);
  assert.equal(BoardId.parse('7ZZZZZZZZZZZZZZZZZZZZZZZZZ').hex(), 'f'.repeat(32));
  assert.equal(BoardId.parse(ulid(1469918176385, zeros)).hex(), `${(1469918176385).toString(16).padStart(12, '0')}${'0'.repeat(20)}`);
});

test('board ids that differ are not deep-equal, and equal ones are, so a comparison of records compares their ids', () => {
  const [one, other] = ['01JDQ00000000000000000000A', '01JDQ00000000000000000000B'];
  assert.notDeepStrictEqual(BoardId.parse(one), BoardId.parse(other));
  assert.deepStrictEqual(BoardId.parse(one), BoardId.parse(one));
});
