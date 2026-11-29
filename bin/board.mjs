#!/usr/bin/env node
import { runCommand } from '../src/command.mjs';
import { finish, processIo } from '../src/process-io.mjs';

finish(await runCommand(process.argv.slice(2), processIo()));
