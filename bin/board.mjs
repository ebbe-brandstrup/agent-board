#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { text } from 'node:stream/consumers';
import { runCommand } from '../src/command.mjs';
import { readConfig } from '../src/config.mjs';
import { openBoard } from '../src/open-board.mjs';

const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const board = async () => openBoard(readConfig({ env: process.env, platform: process.platform, readFile: readFileSync, homedir: homedir() }));
const io = {
  board,
  port: async () => (await board()).port,
  readStdin: () => text(process.stdin),
  emit,
  stopSignal: () => {
    const stop = new AbortController();
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop.abort());
    return stop.signal;
  },
};

const { exitCode, value } = await runCommand(process.argv.slice(2), io);
emit(value);
process.exitCode = exitCode;
