#!/usr/bin/env node
import { AGY_HOOK } from '../src/agy/commands.mjs';
import { EXIT, runSingleCommand } from '../src/command.mjs';
import { finish, processIo } from '../src/process-io.mjs';

const io = processIo();
const outcome = await runSingleCommand('board-agy-hook', AGY_HOOK, process.argv.slice(2), io, { forHarness: true });
await io.closeBoard();
// agy reads a hook's standard output strictly, so a failed invocation prints nothing there, only its reason on standard error.
finish(outcome.exitCode === EXIT.success ? outcome : { ...outcome, stdout: '' }, process);
