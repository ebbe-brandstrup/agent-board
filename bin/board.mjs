#!/usr/bin/env node
import { runCommand } from '../src/command.mjs';
import { ended, processIo } from '../src/process-io.mjs';

const io = processIo();
const outcome = await runCommand(process.argv.slice(2), io);
await ended(outcome, io);
