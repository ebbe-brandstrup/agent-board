import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isAnEndedReader } from './support/values/ended-reader.mjs';

const failedWith = (code) => Object.assign(new Error(`write ${code}`), { code });

test("a write to a command's standard input that fails because the command closed its end first is taken as its input left unread, whichever way the platform says so", () => {
  for (const code of ['EPIPE', 'ENOTCONN', 'ECONNRESET']) assert.equal(isAnEndedReader(failedWith(code)), true, code);
});

test("a write to a command's standard input that fails for any other reason is a failure of the run", () => {
  for (const error of [failedWith('EIO'), failedWith('EBADF'), new Error('no code')]) assert.equal(isAnEndedReader(error), false, error.message);
});
