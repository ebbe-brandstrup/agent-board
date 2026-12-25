import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { RECORDED_HOME, homeRedacted } from './support/values/harness-events.mjs';

const HOME = '/srv/ann';

test('a recording names the home folder as /home/someone, not the folder of the user it was taken as', () => {
  assert.equal(RECORDED_HOME, '/home/someone');
});

test('the home folder in a recording is written as the recorded home, in a path and in the project folder Claude Code names after a path, and nothing else changes', () => {
  const text = JSON.stringify({ cwd: `${HOME}/.cache/work`, transcript_path: `${HOME}/.claude/projects/-srv-ann--cache-work/a.jsonl`, at: HOME, other: '/srv/anna/x', folder: '-srv-anna', elsewhere: '/mysrv/ann' });
  assert.deepEqual(JSON.parse(homeRedacted(text, HOME)), { cwd: '/home/someone/.cache/work', transcript_path: '/home/someone/.claude/projects/-home-someone--cache-work/a.jsonl', at: '/home/someone', other: '/srv/anna/x', folder: '-srv-anna', elsewhere: '/mysrv/ann' });
});

test('the home folder is written as the recorded home wherever it appears whole, in a file URI, under another folder, or before a dot', () => {
  assert.equal(homeRedacted('"file:///srv/ann/x" "/mnt/srv/ann/x" "/srv/ann.old" "a-srv-ann-x"', HOME), '"file:///home/someone/x" "/mnt/home/someone/x" "/home/someone.old" "a-home-someone-x"');
});

test('a recording that still names the home folder in a form the rewrite does not take is refused, whatever the separators or the letter case', () => {
  for (const text of ['"%2Fsrv%2Fann%2Fx"', '"\\\\/srv\\\\/ann\\\\/x"', '"C:\\\\srv\\\\ann"', '"/SRV/ANN/x"', 'srv ann']) assert.throws(() => homeRedacted(text, HOME), /still names the home folder/, text);
});

test('a home folder that is not an absolute path without a trailing slash is refused', () => {
  for (const home of ['', '/', 'srv/ann', '/srv/ann/']) assert.throws(() => homeRedacted('x', home), /home folder must be/, JSON.stringify(home));
});
