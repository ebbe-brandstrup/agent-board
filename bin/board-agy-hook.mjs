#!/usr/bin/env node
import { AGY_HOOK } from '../src/agy/commands.mjs';
import { runSingleCommand } from '../src/command.mjs';
import { finish, processIo } from '../src/process-io.mjs';

const io = processIo();
const outcome = await runSingleCommand('board-agy-hook', AGY_HOOK, process.argv.slice(2), io);
await io.closeBoard();
finish(outcome);
