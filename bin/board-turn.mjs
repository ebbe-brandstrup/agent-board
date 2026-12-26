#!/usr/bin/env node
import { runSingleCommand } from '../src/command.mjs';
import { ended, processIo } from '../src/process-io.mjs';
import { TURN } from '../src/receiver/turn-command.mjs';

const io = processIo();
const outcome = await runSingleCommand('board-turn', TURN, process.argv.slice(2), io);
await ended(outcome, io);
