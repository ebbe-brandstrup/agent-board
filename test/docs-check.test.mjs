import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { argumentsFor } from '../src/forms.mjs';
import { frameWording } from '../src/agy/member-brief.mjs';
import { RECEIVE } from '../src/receiver/commands.mjs';
import { brokenLinks, claudeHookFindings, commandFormFindings, documentedCommandForms, frameWordingFindings, helpCommandForms, invocationFindings, jsonBlockFindings, supervisedForwarderFindings } from '../scripts/docs-check.mjs';

const COMMANDS = ['board', 'board-receive', 'board-read'];
const BOARD_HELP = {
  usage: 'board <subcommand> [arguments]',
  subcommands: { post: { arguments: '--from <id> --to <id> [--reply-to <msg>] <text>' }, facts: { arguments: '<msg>' }, forward: { arguments: '[--watch <ms>] [--idle <ms>]' } },
};
const RECEIVE_HELP = { usage: 'board-receive --as <id> --harness <name> [--timeout <ms>]' };
const READ_HELP = { usage: 'board-read --as <id> --harness <name>' };
const HELPS = { board: BOARD_HELP, 'board-receive': RECEIVE_HELP, 'board-read': READ_HELP };

test("the forms a command's help gives are its usage and each subcommand with its arguments", () => {
  assert.deepEqual(helpCommandForms([BOARD_HELP, READ_HELP]).sort(), [
    'board <subcommand> [arguments]',
    'board facts <msg>',
    'board forward [--watch <ms>] [--idle <ms>]',
    'board post --from <id> --to <id> [--reply-to <msg>] <text>',
    'board-read --as <id> --harness <name>',
  ]);
});

test("a document's command forms are the code lines and backticked table cells that start with a command's name, and nothing else", () => {
  const readme = [
    '# Title',
    'Run `board facts <msg>` in prose, which is not a form.',
    '| Subcommand | Prints |',
    '| --- | --- |',
    '| `board post --from <id> --to <id> <text>` | `{ "id" }` |',
    '```sh',
    'board-read --as <id> --harness <harness>',
    'node /path/to/dist/board.mjs forward',
    '```',
  ].join('\n');
  assert.deepEqual(documentedCommandForms(readme, COMMANDS).sort(), ['board post --from <id> --to <id> <text>', 'board-read --as <id> --harness <harness>']);
});

test('a form the documents give that no help gives, and one the help gives that no document does, are each a finding', () => {
  const findings = commandFormFindings(['board post --from <id> <text>', 'board facts <msg>'], ['board post --from <id> --to <id> <text>', 'board facts <msg>']);
  assert.deepEqual(findings, [
    'documented, but no command gives it: board post --from <id> <text>',
    'given by a command, but not documented: board post --from <id> --to <id> <text>',
  ]);
  assert.deepEqual(commandFormFindings(['board facts <msg>'], ['board facts <msg>']), []);
});

test('a command a document runs, in a code line or inside a JSON string, must name a subcommand and flags its command gives', () => {
  const readme = [
    '```sh',
    'node /path/to/agent-board/dist/board.mjs forwad --watch 200',
    'node /path/to/agent-board/dist/board.mjs forward --watch 200',
    'node /path/to/agent-board/dist/board.mjs post --from run/a --to run/b --reply <id> \'hi\'',
    '```',
    '```json',
    '{ "command": "node /path/to/agent-board/dist/board-receive.mjs --as run/a --harnes claude", "allow": ["Bash(node /p/dist/board.mjs post *)"] }',
    '```',
  ].join('\n');
  assert.deepEqual(invocationFindings(readme, HELPS), [
    'runs board with forwad, which is not one of its subcommands: node /path/to/agent-board/dist/board.mjs forwad --watch 200',
    "runs board post with --reply, which it does not take: node /path/to/agent-board/dist/board.mjs post --from run/a --to run/b --reply <id> 'hi'",
    'runs board-receive with --harnes, which it does not take: node /path/to/agent-board/dist/board-receive.mjs --as run/a --harnes claude',
  ]);
});

test("a systemd unit's ExecStart and a launchd job's ProgramArguments must run a subcommand and flags their command gives", () => {
  const plist = (...words) => ['```xml', '<key>ProgramArguments</key>', '<array>', ...words.map((word) => `  <string>${word}</string>`), '</array>', '```'];
  const readme = [
    '```ini',
    'ExecStart=/usr/bin/node /opt/agent-board/dist/board.mjs forwad --watch 200',
    'ExecStart=/usr/bin/node /opt/agent-board/dist/board.mjs forward --watch 200 --idle 300000',
    '```',
    ...plist('/usr/bin/node', '/opt/agent-board/dist/board.mjs', 'forwad', '--watch', '200'),
    ...plist('/usr/bin/node', '/opt/agent-board/dist/board.mjs', 'forward', '--watch', '200', '--idel', '300000'),
    ...plist('/usr/bin/node', '/opt/agent-board/dist/board.mjs', 'forward', '--watch', '200', '--idle', '300000'),
  ].join('\n');
  assert.deepEqual(invocationFindings(readme, HELPS), [
    'runs board with forwad, which is not one of its subcommands: node /opt/agent-board/dist/board.mjs forwad --watch 200',
    'runs board with forwad, which is not one of its subcommands: node /opt/agent-board/dist/board.mjs forwad --watch 200',
    'runs board forward with --idel, which it does not take: node /opt/agent-board/dist/board.mjs forward --watch 200 --idel 300000',
  ]);
});

test('an ExecStart or a ProgramArguments that runs no command of the package is a finding, and a launchd EnvironmentVariables dict or WatchPaths list is not one', () => {
  const readme = [
    '```ini',
    'ExecStart=/usr/bin/node /opt/agent-board/dist/bord.mjs forward --watch 200',
    '```',
    '```xml',
    '<key>ProgramArguments</key>',
    '<array>',
    '  <string>/usr/bin/true</string>',
    '</array>',
    '<key>EnvironmentVariables</key>',
    '<dict>',
    '  <key>BOARD_CONFIG</key>',
    '  <string>/etc/agent-board/config.json</string>',
    '</dict>',
    '<key>WatchPaths</key>',
    '<array>',
    '  <string>/srv/board/members/run/a/.outbox</string>',
    '</array>',
    '```',
  ].join('\n');
  assert.deepEqual(invocationFindings(readme, HELPS), [
    'runs no command of this package: ExecStart=/usr/bin/node /opt/agent-board/dist/bord.mjs forward --watch 200',
    'runs no command of this package: /usr/bin/true',
  ]);
});

test('an ExecStart is read with or without spaces around its =, and one continued onto the next line is a finding that its command cannot be read', () => {
  const readme = [
    '```ini',
    'ExecStart = /usr/bin/true',
    'ExecStart =/usr/bin/node /opt/agent-board/dist/board.mjs forward --watch 200 --idle 300000',
    'ExecStart=/usr/bin/node /opt/agent-board/dist/board.mjs forward --watch 200 \\',
    '  --idel 300000',
    '```',
  ].join('\n');
  assert.deepEqual(invocationFindings(readme, HELPS), [
    'cannot read the command an ExecStart runs, which continues onto the next line: ExecStart=/usr/bin/node /opt/agent-board/dist/board.mjs forward --watch 200 \\',
    'runs no command of this package: ExecStart = /usr/bin/true',
  ]);
});

test('a launchd job whose command cannot be read whole is a finding that says why, and its arguments are not taken from what can be read', () => {
  const node = '<string>/usr/bin/node</string>';
  const board = '<string>/opt/agent-board/dist/board.mjs</string>';
  const forward = '<string>forward</string>';
  const idle = '<string>300000</string>';
  const jobs = [
    {
      shape: 'an array with no </array>',
      lines: ['<key>ProgramArguments</key>', '<array>', node, board, forward, '<string>--idel</string>', idle],
      finding: 'cannot read the command of a launchd job: its array has no </array>',
    },
    {
      shape: 'a comment beside a string',
      lines: ['<key>ProgramArguments</key>', '<array>', node, board, forward, '<string>--idel</string> <!-- typo -->', idle, '</array>'],
      finding: 'cannot read the command of a launchd job: a line of its array is not one <string>…</string>: <string>--idel</string> <!-- typo -->',
    },
    {
      shape: 'two strings on one line',
      lines: ['<key>ProgramArguments</key>', '<array>', node, board, forward, '<string>--idel</string><string>300000</string>', '</array>'],
      finding: 'cannot read the command of a launchd job: a line of its array is not one <string>…</string>: <string>--idel</string><string>300000</string>',
    },
    {
      shape: 'a string split across lines',
      lines: ['<key>ProgramArguments</key>', '<array>', node, board, forward, '<string>--idel', '</string>', idle, '</array>'],
      finding: 'cannot read the command of a launchd job: a line of its array is not one <string>…</string>: <string>--idel',
    },
    {
      shape: 'the key and <array> on one line',
      lines: ['<key>ProgramArguments</key><array>', node, board, forward, '<string>--idel</string>', idle, '</array>'],
      finding: 'cannot read the command of a launchd job: its key shares a line with other text: <key>ProgramArguments</key><array>',
    },
    {
      shape: 'a blank line between the key and <array>',
      lines: ['<key>ProgramArguments</key>', '', '<array>', node, board, forward, '<string>--idel</string>', idle, '</array>'],
      finding: 'cannot read the command of a launchd job: <key>ProgramArguments</key> is not followed on the next line by <array>',
    },
    {
      shape: 'a Program key',
      lines: ['<key>Program</key>', '<string>/opt/agent-board/bin/forward --idel 300000</string>'],
      finding: 'cannot read the command of a launchd job: it has a Program key, which this check does not read; give the whole command in ProgramArguments',
    },
  ];
  for (const { shape, lines, finding } of jobs) {
    const readme = ['```xml', ...lines, '```'].join('\n');
    assert.deepEqual(invocationFindings(readme, HELPS), [finding], shape);
  }
});

const FORWARDER_LEASE_MS = 10_000;
const KEPT = '/usr/bin/node /opt/agent-board/dist/board.mjs forward --watch 200 --grants /srv/board/grants';
const supervisedFindings = (...blocks) => supervisedForwarderFindings(blocks.flat().join('\n'), { forwarderLease: FORWARDER_LEASE_MS });

/** A systemd unit as a code block: `unit` and `service` are the lines of its [Unit] and [Service] sections, after which its ExecStart runs `command`. */
const systemdUnit = ({ unit = ['StartLimitIntervalSec=0'], service = ['Restart=always', 'RestartSec=10s'], command = KEPT } = {}) => [
  '```ini', '[Unit]', 'Description=agent-board forwarder', ...unit, '', '[Service]', `ExecStart=${command}`, ...service, '', '[Install]', 'WantedBy=multi-user.target', '```',
];

/** A launchd job as a code block, running `command`, with `more` lines after its ProgramArguments. */
const launchdJob = ({ command = KEPT, more = ['<key>KeepAlive</key>', '<true/>'] } = {}) => [
  '```xml', '<dict>', '<key>ProgramArguments</key>', '<array>', ...command.split(' ').map((word) => `<string>${word}</string>`), '</array>', ...more, '</dict>', '```',
];

test('a supervisor that restarts a kept forwarder at least one forwarder lease apart and never gives up is no finding, in any spelling of its pacing the check reads', () => {
  assert.deepEqual(supervisedFindings(systemdUnit(), launchdJob()), []);
  for (const restartSec of ['10', '10000ms', '1min', '1m 30s', '10 s', '2h']) assert.deepEqual(supervisedFindings(systemdUnit({ service: ['Restart=on-failure', `RestartSec = ${restartSec}`] })), [], restartSec);
  assert.deepEqual(supervisedFindings(launchdJob({ more: ['<key>KeepAlive</key>', '<true/>', '<key>ThrottleInterval</key>', '<integer>10</integer>'] })), []);
});

test('a systemd unit that keeps a forwarder running, whose restarts could give up or come sooner than a forwarder lease, is a finding that says what to give', () => {
  const units = [
    { shape: 'no StartLimitIntervalSec', unit: [], finding: 'gives up on it once systemd\'s start limit is hit, as by starts refused forwarder-running while another forwarder\'s lease is live; give StartLimitIntervalSec=0 in its [Unit] section' },
    { shape: 'a StartLimitIntervalSec other than 0', unit: ['StartLimitIntervalSec=10'], finding: 'gives up on it once systemd\'s start limit is hit, as by starts refused forwarder-running while another forwarder\'s lease is live; give StartLimitIntervalSec=0 in its [Unit] section' },
    { shape: 'StartLimitIntervalSec=0 in [Service], where systemd does not take it', unit: [], service: ['Restart=always', 'RestartSec=10s', 'StartLimitIntervalSec=0'], finding: 'gives up on it once systemd\'s start limit is hit, as by starts refused forwarder-running while another forwarder\'s lease is live; give StartLimitIntervalSec=0 in its [Unit] section' },
    { shape: 'no Restart', service: ['RestartSec=10s'], finding: 'does not start it again when it ends; give Restart=always or Restart=on-failure' },
    { shape: 'a Restart that leaves out an exit with a failure code', service: ['Restart=on-abnormal', 'RestartSec=10s'], finding: 'does not start it again when it ends; give Restart=always or Restart=on-failure' },
    { shape: 'no RestartSec', service: ['Restart=always'], finding: `restarts it sooner than a forwarder lease (${FORWARDER_LEASE_MS} ms), after systemd's default of 100 ms, so each start is refused forwarder-running while the last one's lease is live; give RestartSec= of at least that` },
    { shape: 'a RestartSec under the lease', service: ['Restart=always', 'RestartSec=5s'], finding: `restarts it sooner than a forwarder lease (${FORWARDER_LEASE_MS} ms), after 5000 ms, so each start is refused forwarder-running while the last one's lease is live; give RestartSec= of at least that` },
    { shape: 'a RestartSec the check cannot read', service: ['Restart=always', 'RestartSec=soon'], finding: 'has a RestartSec= this check cannot read, soon; give it as a number of seconds, or with a unit such as 10s' },
  ];
  for (const { shape, unit, service, finding } of units) {
    assert.deepEqual(supervisedFindings(systemdUnit({ unit, service })), [`a systemd unit that keeps a forwarder running ${finding}: ExecStart=${KEPT}`], shape);
  }
});

test('a launchd job that keeps a forwarder running, whose restarts could stop or come sooner than a forwarder lease, is a finding that says what to give', () => {
  const jobs = [
    { shape: 'no KeepAlive', more: [], finding: 'does not start it again when it ends; give KeepAlive as <true/>' },
    { shape: 'a KeepAlive false', more: ['<key>KeepAlive</key>', '<false/>'], finding: 'does not start it again when it ends; give KeepAlive as <true/>' },
    { shape: 'a KeepAlive dict, which starts it again only on the conditions it names', more: ['<key>KeepAlive</key>', '<dict>', '<key>SuccessfulExit</key>', '<false/>', '</dict>'], finding: 'does not start it again when it ends; give KeepAlive as <true/>' },
    { shape: 'a ThrottleInterval under the lease', more: ['<key>KeepAlive</key>', '<true/>', '<key>ThrottleInterval</key>', '<integer>5</integer>'], finding: `restarts it sooner than a forwarder lease (${FORWARDER_LEASE_MS} ms), after 5000 ms, so each start is refused forwarder-running while the last one's lease is live; give no ThrottleInterval, or one of at least that` },
    { shape: 'a ThrottleInterval the check cannot read', more: ['<key>KeepAlive</key>', '<true/>', '<key>ThrottleInterval</key>', '<string>10</string>'], finding: 'has a ThrottleInterval this check cannot read, <string>10</string>; give it as one <integer> line of seconds' },
  ];
  for (const { shape, more, finding } of jobs) {
    assert.deepEqual(supervisedFindings(launchdJob({ more })), [`a launchd job that keeps a forwarder running ${finding}: ${KEPT}`], shape);
  }
});

const IDLE = '/usr/bin/node /opt/agent-board/dist/board.mjs forward --watch 200 --idle 300000';

test('a supervisor whose forwarder ends idle need not restart it, and one that runs another command is not judged', () => {
  const other = '/usr/bin/node /opt/agent-board/dist/board.mjs keep';
  assert.deepEqual(supervisedFindings(systemdUnit({ service: [], command: IDLE }), launchdJob({ command: IDLE, more: [] })), []);
  assert.deepEqual(supervisedFindings(systemdUnit({ unit: [], service: [], command: other }), launchdJob({ command: other, more: [] })), []);
});

test('a systemd unit started on a path, whose forwarder ends idle, gives up on starting it once its start limit is hit unless it gives StartLimitIntervalSec=0 in [Unit]', () => {
  for (const { shape, unit, service = [] } of [
    { shape: 'no StartLimitIntervalSec', unit: [] },
    { shape: 'StartLimitIntervalSec=0 in [Service]', unit: [], service: ['StartLimitIntervalSec=0'] },
  ]) {
    assert.deepEqual(supervisedFindings(systemdUnit({ unit, service, command: IDLE })), [`a systemd unit that starts a forwarder gives up on it once systemd's start limit is hit, as by starts refused forwarder-running while another forwarder's lease is live; give StartLimitIntervalSec=0 in its [Unit] section: ExecStart=${IDLE}`], shape);
  }
});

test('a JSON code block must parse, and one holding a grants table must be a table the board takes whole', () => {
  const readme = [
    '```json',
    '{ "members": { "run/a": { "address": ["run/b"] } } }',
    '```',
    '```json',
    '{ "members": { "run/a": { "address": ["run/b"] }, }',
    '```',
    '```json',
    '{ "members": { "run/a": { "adress": ["run/b"] } } }',
    '```',
  ].join('\n');
  const leftOut = (table) => (Object.values(table.members).some((member) => !('address' in member)) ? ['a member names no address'] : []);
  const findings = jsonBlockFindings(readme, leftOut);
  assert.equal(findings.length, 2);
  assert.match(findings[0], /^a JSON block does not parse: /);
  assert.equal(findings[1], 'a grants table the board does not take whole: a member names no address');
});

test('a relative link to nothing is broken; a web link, an anchor, a folder, a link from the root and a link in code are not', () => {
  const files = [{ path: 'docs/guide.md', text: '[up](../README.md) [gone](missing.md) [web](https://example.com) [here](#top) [part](../README.md#use) [specs](../specs/) [root](/README.md) `[x](nowhere.md)`' }];
  const exists = (file) => ['README.md', 'specs'].includes(file);
  assert.deepEqual(brokenLinks(files, exists), ['docs/guide.md links to missing.md, which does not exist']);
});

test('a subcommand that takes no arguments is given as its name alone', () => {
  assert.deepEqual(helpCommandForms([{ usage: 'board <subcommand> [arguments]', subcommands: { keep: { arguments: '' } } }]), ['board <subcommand> [arguments]', 'board keep']);
});

const receiverArguments = (args) => argumentsFor(RECEIVE.form, args);
const LIMIT = 2147483;
const receiverHook = (command, fields) => ({ type: 'command', command, ...fields });
const settingsWith = (hooks) => `\`\`\`json\n${JSON.stringify({ hooks: { SessionStart: [{ hooks }] } })}\n\`\`\``;
const findingsFor = (hook) => claudeHookFindings(settingsWith([hook]), { limit: LIMIT, receiverArguments });

test('a Claude Code hook a document gives for a claude receiver runs with asyncRewake and the longest timeout Claude Code holds, however the command spells its harness', () => {
  for (const command of ['node dist/board-receive.mjs --as run/critic --harness claude', "node '/a path/dist/board-receive.mjs' --harness=claude --as run/critic", 'board-receive --as run/critic --harness "claude"']) {
    assert.deepEqual(findingsFor(receiverHook(command, { asyncRewake: true, timeout: LIMIT })), [], command);
    assert.equal(findingsFor(receiverHook(command, { asyncRewake: true, timeout: 60 })).length, 1, command);
  }
});

test('a claude receiver hook with a timeout below, above or without the limit, or without asyncRewake, is a finding that says what it does and what to give', () => {
  const command = 'node dist/board-receive.mjs --as run/critic --harness=claude';
  assert.deepEqual(findingsFor(receiverHook(command, { asyncRewake: true, timeout: 86400 })), [`a claude receiver hook with a timeout of 86400, which ends the receiver before it renews itself; give ${LIMIT}`]);
  assert.deepEqual(findingsFor(receiverHook(command, { asyncRewake: true, timeout: LIMIT + 1 })), [`a claude receiver hook with a timeout of ${LIMIT + 1}, more than Claude Code holds, which ends the receiver at once; give ${LIMIT}`]);
  assert.deepEqual(findingsFor(receiverHook(command, { asyncRewake: true })), [`a claude receiver hook with no timeout, so Claude Code's default ends the receiver before it renews itself; give ${LIMIT}`]);
  assert.deepEqual(findingsFor(receiverHook(command, { timeout: LIMIT })), ['a claude receiver hook without asyncRewake, whose exit wakes nothing']);
});

test('a claude receiver hook given --timeout is a finding, since the receiver then ends quietly before it renews itself', () => {
  for (const command of ['node dist/board-receive.mjs --as run/critic --harness claude --timeout 5000', 'board-receive --timeout=5000 --as run/critic --harness=claude']) {
    assert.deepEqual(findingsFor(receiverHook(command, { asyncRewake: true, timeout: LIMIT })), ['a claude receiver hook given --timeout, which ends the receiver quietly before it renews itself, leaving an idle session deaf; give none'], command);
  }
});

test("a hook for another harness's receiver, or for another command, is left alone, and one whose arguments the receiver refuses is a finding", () => {
  assert.deepEqual(findingsFor(receiverHook('node dist/board-receive.mjs --as run/critic --harness pi', { timeout: 5 })), []);
  assert.deepEqual(findingsFor(receiverHook('echo --harness claude board-receive', { timeout: 5 })), []);
  assert.deepEqual(findingsFor(receiverHook('node dist/board-read.mjs --as run/critic --harness claude', { timeout: 5 })), []);
  const [refused] = findingsFor(receiverHook('node dist/board-receive.mjs --as run/critic --harness claude --wait 5', { asyncRewake: true, timeout: LIMIT }));
  assert.match(refused, /^a board-receive hook whose arguments the receiver refuses: /);
});

test('A26 frameWordingFindings passes when README has no frame wording lines and fails when it quotes a line of frameWording()', () => {
  const frame = frameWording();
  const cleanReadme = [
    '# agent-board',
    '',
    'Run `board brief --as run/critic` to print the shared frame wording and member identity.',
    '',
    '```text',
    'Message <id> on thread <thread> from <member>, <what the board verified the sender by>, <n> characters follow:',
    '| <the first line of the message\'s text>',
    '| <each further line>',
    'End of message <id>.',
    '```',
  ].join('\n');
  assert.deepEqual(frameWordingFindings(cleanReadme, frame), []);

  const quotedLine = '- Reply with the `post` command named in your member brief, using `--reply-to <id>`.';
  const quotingReadme = `${cleanReadme}\n\n${quotedLine}\n`;
  assert.deepEqual(frameWordingFindings(quotingReadme, frame), [
    `duplicates frame wording from board brief instead of pointing to it: ${quotedLine}`,
  ]);
});
