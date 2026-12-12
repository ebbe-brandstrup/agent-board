#!/usr/bin/env node
import { runCommand } from '../src/command.mjs';
import { finish, processIo } from '../src/process-io.mjs';

const io = processIo();
const outcome = await runCommand(process.argv.slice(2), io);
await io.closeBoard();
finish(outcome, process);
