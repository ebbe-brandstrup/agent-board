#!/usr/bin/env node
import { runSingleCommand } from '../src/command.mjs';
import { ended, processIo } from '../src/process-io.mjs';
import { READ } from '../src/receiver/commands.mjs';

const io = processIo();
const outcome = await runSingleCommand('board-read', READ, process.argv.slice(2), io);
await ended(outcome, io);
