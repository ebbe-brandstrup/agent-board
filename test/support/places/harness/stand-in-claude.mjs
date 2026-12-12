#!/usr/bin/env node
/**
 * A stand-in for a Claude Code session, doing what Claude Code was observed to do with hooks run
 * with `asyncRewake`. It runs the receive command as its SessionStart hook, with that event on
 * standard input. When a receiver exits 2 it shows the receiver's standard error to the model in a
 * prompt of the shape Claude Code gives it, and runs the receive command again as that prompt's
 * UserPromptSubmit hook, with the prompt in the event. Once it has done what a receiver's end has
 * it do, it records `receiver-handled`, saying whether it woke the session, so a case can tell a
 * session not woken from one not woken yet. On SIGUSR1 it takes a prompt typed by hand,
 * holding no message, and runs the receive command for it the same way. On SIGTERM it sends SIGTERM
 * to the receiver it ran last, as Claude Code does when its session ends, and exits once that
 * receiver has.
 *
 * Every event carries the session's id, as Claude Code's do: `stand-in-<pid>`, so each stand-in is
 * a session of its own. Its SessionStart's `source` is `startup`. On SIGUSR2 it compacts its
 * conversation, running the receive command as a SessionStart hook whose `source` is `compact`, in
 * the same process, as Claude Code does.
 *
 * Usage: stand-in-claude.mjs <events file> <receive command>. With
 * `STAND_IN_STOPPED_BEFORE_START=1` the SessionStart hook's shell stops itself before it starts the
 * receive command.
 */
import { STOPPED_BEFORE_START, standIn } from './hook.mjs';

const [events, receiveCommand] = process.argv.slice(2);
const { record, hook } = standIn(events);
const firstPrefix = process.env.STAND_IN_STOPPED_BEFORE_START === '1' ? STOPPED_BEFORE_START : '';
const SESSION_ID = `stand-in-${process.pid}`;
const sessionStart = (source) => JSON.stringify({ session_id: SESSION_ID, hook_event_name: 'SessionStart', source });
const promptEvent = (prompt) => JSON.stringify({ session_id: SESSION_ID, hook_event_name: 'UserPromptSubmit', prompt });
const wakePrompt = (stderr) => `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "SessionStart:startup": ${stderr}\n</system-reminder>`;

let latest;
let stopping = false;

function arm(input, prefix = '') {
  const receiver = hook(`${prefix}${receiveCommand}`, input);
  latest = receiver;
  receiver.ended.then((ended) => {
    record({ event: 'receiver-ended', ...ended });
    const woke = ended.status === 2 && !stopping;
    const prompt = woke ? wakePrompt(ended.stderr) : undefined;
    if (woke) record({ event: 'prompt', prompt });
    record({ event: 'receiver-handled', woke });
    if (woke) arm(promptEvent(prompt));
  });
}

arm(sessionStart('startup'), firstPrefix);
process.on('SIGUSR1', () => {
  record({ event: 'typed' });
  arm(promptEvent('a prompt typed by hand'));
});
process.on('SIGUSR2', () => {
  record({ event: 'compacted' });
  arm(sessionStart('compact'));
});
process.once('SIGTERM', async () => {
  stopping = true;
  latest.child.kill('SIGTERM');
  await latest.ended;
  process.exit(0);
});
setInterval(() => {}, 60_000);
