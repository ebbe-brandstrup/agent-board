#!/usr/bin/env node
import { runSingleCommand } from '../src/command.mjs';
import { finish, processIo } from '../src/process-io.mjs';
import { READ } from '../src/receiver/commands.mjs';

finish(await runSingleCommand('board-read', READ, process.argv.slice(2), processIo(), { forHarness: true }));
