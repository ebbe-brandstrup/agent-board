import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { fieldsGiven, MAX_FIELDS, MAX_FIELD_KEY_LENGTH, postFields } from '../src/post-fields.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { MAX_SHORT_LINE_LENGTH } from '../src/short-line.mjs';

const badField = (error) => error instanceof BoardRefusal && error.code === 'bad-field';

test('A35: fields come back as given, the question among them', () => {
  const given = { topic: 'CI  speed ', 'release-2': 'é', question: { source: 'decisions', id: 'Q 7/b' } };
  assert.deepEqual(postFields(given), { topic: 'CI  speed ', 'release-2': 'é', question: { source: 'decisions', id: 'Q 7/b' } });
});

test('fields cannot be changed after they are made, the question included, nor through the value they were made from', () => {
  const given = { topic: 'CI', question: { source: 'decisions', id: '7' } };
  const fields = postFields(given);
  given.question.id = '8';
  assert.equal(fields.question.id, '7');
  assert.throws(() => { fields.topic = 'x'; }, TypeError);
  assert.throws(() => { fields.question.id = 'x'; }, TypeError);
});

test('A35: a post names the texts a program declared it typed, by the references the program gave', () => {
  const typed = [{ source: 'mail', id: 'root-7' }, { source: 'mail', id: 'root-8' }];
  const fields = postFields({ typed });
  assert.deepEqual(fields, { typed });
  typed[0].id = 'x';
  assert.equal(fields.typed[0].id, 'root-7');
  assert.throws(() => { fields.typed[0].id = 'x'; }, TypeError);
  assert.throws(() => { fields.typed.push({ source: 'mail', id: '9' }); }, TypeError);
});

test('a post names at most MAX_FIELDS typed references and is refused past it', () => {
  const references = (count) => Array.from({ length: count }, (_, index) => ({ source: 'mail', id: String(index) }));
  postFields({ typed: references(MAX_FIELDS) });
  assert.throws(() => postFields({ typed: references(MAX_FIELDS + 1) }), badField);
});

for (const stamped of ['project', 'effort']) {
  test(`A35: a sender's ${stamped} is refused, with a reason saying the board gives it`, () => {
    assert.throws(() => postFields({ [stamped]: 'x' }), (error) => badField(error) && error.message.includes(stamped) && /the board/.test(error.message));
  });
}

const refused = {
  'fields that are a list': ['topic'],
  'fields that are text': 'topic',
  'no fields at all': null,
  'a key with a capital': { Topic: 'x' },
  'a key with a space': { 'a b': 'x' },
  'an empty key': { '': 'x' },
  'a key that names the prototype': JSON.parse('{ "__proto__": "x" }'),
  'a value that is a number': { topic: 7 },
  'a value that is empty': { topic: '' },
  'a value that is a nested object': { topic: { a: 'b' } },
  'a value of two lines': { topic: 'a\nb' },
  'a value holding a line separator': { topic: 'a\u2028b' },
  'a question that is text': { question: 'Q7' },
  'a question with no id': { question: { source: 'decisions' } },
  'a question with another key': { question: { source: 'decisions', id: '7', answer: 'yes' } },
  'a question whose id is two lines': { question: { source: 'decisions', id: '7\n8' } },
  'typed references that are text': { typed: 'mail:7' },
  'typed references that are one reference': { typed: { source: 'mail', id: '7' } },
  'typed references that are none': { typed: [] },
  'a typed reference with no id': { typed: [{ source: 'mail' }] },
  'a typed reference whose id is two lines': { typed: [{ source: 'mail', id: '7\n8' }] },
};

for (const [name, value] of Object.entries(refused)) {
  test(`${name}: refused as bad-field`, () => {
    assert.throws(() => postFields(value), badField);
  });
}

test('a key, a value and the number of fields are each taken at their bound and refused past it', () => {
  const some = (count) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, 'x']));
  postFields({ ['k'.repeat(MAX_FIELD_KEY_LENGTH)]: 'v'.repeat(MAX_SHORT_LINE_LENGTH) });
  postFields(some(MAX_FIELDS));
  for (const past of [{ ['k'.repeat(MAX_FIELD_KEY_LENGTH + 1)]: 'v' }, { k: 'v'.repeat(MAX_SHORT_LINE_LENGTH + 1) }, some(MAX_FIELDS + 1)]) {
    assert.throws(() => postFields(past), badField);
  }
});

test('the fields a command is given one by one are one set, with its question among them, and none where it gives none', () => {
  const question = { source: 'tracker', id: '7' };
  assert.deepEqual(fieldsGiven([['status', 'done'], ['note', 'x']], question), { status: 'done', note: 'x', question });
  assert.equal(fieldsGiven(undefined, undefined), undefined);
});

test('a field given twice is refused, rather than one of the two dropped', () => {
  for (const [pairs, question] of [[[['a', '1'], ['a', '2']], undefined], [[['question', 'x']], { source: 'tracker', id: '7' }]]) {
    assert.throws(() => fieldsGiven(pairs, question), ({ code }) => code === 'bad-field');
  }
});
