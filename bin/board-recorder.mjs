#!/usr/bin/env node
import { runSingleCommand } from '../src/command.mjs';
import { ended, processIo } from '../src/process-io.mjs';
import { RECORD } from '../src/recorder/command.mjs';

const io = processIo();
const outcome = await runSingleCommand('board-recorder', RECORD, process.argv.slice(2), io);
await ended(outcome, io);
