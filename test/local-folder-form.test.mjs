import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BOARD_FORM } from '../src/board-form.mjs';
import { folderFormDecision, folderNotMadeYet } from '../src/local/folder-form.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const ROOT = '/srv/board';
const OWNER = 501;
const OTHER = 502;
const NOTHING_HELD = ['absent', 'absent', 'empty folder', 'absent'];
const HOLDING = { 'a file': ['file', 'absent', 'absent', 'absent'], 'a folder holding something': ['absent', 'folder holding something', 'absent', 'absent'], 'a folder it cannot read': ['absent', 'absent', 'absent', 'unreadable'] };
const decided = (observed) => folderFormDecision(ROOT, { data: NOTHING_HELD, form: undefined, owner: OWNER, user: OWNER, ...observed });
const refused = (code, ...says) => (error) => error instanceof BoardRefusal && error.code === code && says.every((said) => error.message.includes(said));

test("a board folder that names this build's form is served, whatever it holds and whoever opens it", () => {
  for (const data of [NOTHING_HELD, ...Object.values(HOLDING)]) {
    for (const owner of [OWNER, OTHER, undefined]) assert.equal(decided({ form: BOARD_FORM, data, owner }), 'serve', JSON.stringify({ data, owner }));
  }
});

test('A60 a board folder that names another form, or a text that is no form, is refused bad-record, saying to start a new board folder', () => {
  for (const form of ['0', '6', `${BOARD_FORM}0`, `${BOARD_FORM}\n`, '', 'not a form']) {
    for (const data of [NOTHING_HELD, HOLDING['a file']]) {
      assert.throws(() => decided({ form, data }), refused('bad-record', ROOT, JSON.stringify(form), JSON.stringify(BOARD_FORM), 'start a new board folder'), JSON.stringify(form));
    }
  }
});

test("a board folder that names no form but holds what the board keeps, a file, a folder holding something, or a folder it cannot read, is refused bad-record as an earlier build's, saying to start a new board folder", () => {
  for (const [holding, data] of Object.entries(HOLDING)) {
    for (const owner of [OWNER, OTHER, undefined]) {
      assert.throws(() => decided({ data, owner }), refused('bad-record', ROOT, 'earlier build', 'start a new board folder'), `${holding}, owned by ${owner}`);
    }
  }
});

test('a board folder that names no form and holds nothing the board keeps, its places absent or empty folders, is named by its owner, or by whoever makes it where it is not there', () => {
  for (const data of [NOTHING_HELD, ['absent', 'absent', 'absent', 'absent'], ['empty folder', 'empty folder', 'empty folder', 'empty folder']]) {
    assert.equal(decided({ data, owner: OWNER }), 'name', JSON.stringify(data));
    assert.equal(decided({ data, owner: undefined }), 'name', JSON.stringify(data));
  }
});

test('a new board folder that another user owns is refused no-board, saying who makes it', () => {
  assert.throws(() => decided({ owner: OTHER }), refused('no-board', ROOT, 'not made yet', 'this user may not make it', 'owns the folder', 'may make it where it is not there'));
});

test('the refusal for a board folder this user cannot make is the no-board refusal a new folder another user owns gets, saying who makes it', () => {
  const refusal = folderNotMadeYet(ROOT);
  assert.ok(refused('no-board', ROOT, 'not made yet', 'this user may not make it', 'owns the folder', 'may make it where it is not there')(refusal), refusal.message);
  assert.throws(() => decided({ owner: OTHER }), (error) => error.message === refusal.message);
});
