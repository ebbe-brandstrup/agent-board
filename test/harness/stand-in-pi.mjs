#!/usr/bin/env node
/**
 * A stand-in for a pi session with an extension that keeps the `pi` row's contract: it runs the
 * receive command with `--session` naming its session, `stand-in-pi-<pid>`, as the extension gives
 * it from pi's session manager, and `--session-start startup`, when the session starts, with nothing
 * on its input; when a receiver exits 0 with `text` in its printed value, it sends that text as a
 * follow-up message, and runs the receive command again, without `--session-start`, with the text
 * as pi's `input` event carries it on standard input.
 *
 * Usage: stand-in-pi.mjs <events file> <receive command>.
 */
import { standIn } from './hook.mjs';

const [events, receiveCommand] = process.argv.slice(2);
const { record, hook } = standIn(events);
const withSession = `${receiveCommand} --session stand-in-pi-${process.pid}`;

let [command, input] = [`${withSession} --session-start startup`, ''];
for (;;) {
  const ended = await hook(command, input).ended;
  record({ event: 'receiver-ended', ...ended });
  if (ended.status !== 0 || typeof ended.value?.text !== 'string') break;
  record({ event: 'follow-up', text: ended.value.text });
  [command, input] = [withSession, ended.value.text];
}
setInterval(() => {}, 60_000);
