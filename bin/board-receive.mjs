#!/usr/bin/env node
import '../src/receiver/session-parent.mjs';
import { runSingleCommand } from '../src/command.mjs';
import { finish, processIo } from '../src/process-io.mjs';
import { RECEIVE } from '../src/receiver/commands.mjs';

const io = processIo();
const outcome = await runSingleCommand('board-receive', RECEIVE, process.argv.slice(2), io, { forHarness: true });
await io.closeBoard();
finish(outcome, process);
