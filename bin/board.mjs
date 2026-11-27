#!/usr/bin/env node
import { runCommand } from '../src/command.mjs';

const { exitCode, value } = runCommand(process.argv.slice(2));
process.stdout.write(`${JSON.stringify(value)}\n`);
process.exitCode = exitCode;
