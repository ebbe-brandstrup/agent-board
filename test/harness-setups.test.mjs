import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { commandLine, sandboxProfile } from './support/values/command-line.mjs';
import { terminalOn } from './support/values/terminal.mjs';
import { HARNESS_SETUPS, SCRIPTED_MODEL_KEY, harnessEnvironment, harnessHere, installedFiles, programOn } from './support/values/harness-setups.mjs';
import { OFFERS, leftOutUnlessOffered, leftOutWhereOffered } from './support/values/harness-offers.mjs';

const GIVEN = Object.freeze({
  root: '/tmp/case/claude',
  model: 'http://127.0.0.1:4791',
  proxy: 'http://127.0.0.1:4792',
  board: { BOARD_CONFIG: '/tmp/case/board/config.json', BOARD_STATE: '/tmp/case/board/state', NODE_OPTIONS: '--import=/pkg/no-forwarder.mjs', PATH: '/owner/bin', HOME: '/home/owner' },
  member: 'run/critic',
  nodeFolder: '/opt/node/bin',
});

describe("a harness's environment is a closed list, built from what it is given", () => {
  test("a variable of the board's environment that is not on the list does not reach the harness, whatever it is named", () => {
    const board = { ...GIVEN.board, AGENT_DECK_ON: '1', CLAUDE_CODE_PLUGIN_DIRS: '/home/owner/plugins', A_VARIABLE_NOBODY_LISTED: 'x' };
    const environment = harnessEnvironment(HARNESS_SETUPS.claude, { ...GIVEN, board });
    assert.deepEqual(Object.keys(environment).sort(), [
      'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'BOARD_CONFIG', 'BOARD_MEMBER', 'BOARD_STATE', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_TMPDIR', 'CLAUDE_CONFIG_DIR',
      'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'LANG', 'NODE_OPTIONS', 'NO_PROXY', 'PATH', 'TERM', 'TMPDIR',
    ]);
  });

  test("the harness's home, temporary folder and own state are in the test's folder, and the board's variables are the board's", () => {
    const environment = harnessEnvironment(HARNESS_SETUPS.claude, GIVEN);
    assert.deepEqual(
      [environment.HOME, environment.TMPDIR, environment.CLAUDE_CONFIG_DIR, environment.CLAUDE_CODE_TMPDIR, environment.BOARD_CONFIG, environment.BOARD_STATE, environment.NODE_OPTIONS, environment.BOARD_MEMBER],
      ['/tmp/case/claude/home', '/tmp/case/claude/tmp', '/tmp/case/claude/home/.claude', '/tmp/case/claude/tmp', '/tmp/case/board/config.json', '/tmp/case/board/state', '--import=/pkg/no-forwarder.mjs', 'run/critic'],
    );
  });

  test('the harness reaches the scripted model with the scripted key, and every other host through the proxy', () => {
    const environment = harnessEnvironment(HARNESS_SETUPS.claude, GIVEN);
    assert.deepEqual([environment.ANTHROPIC_BASE_URL, environment.ANTHROPIC_API_KEY, environment.HTTPS_PROXY, environment.HTTP_PROXY, environment.NO_PROXY], [GIVEN.model, SCRIPTED_MODEL_KEY, GIVEN.proxy, GIVEN.proxy, '127.0.0.1']);
  });

  test("the search path holds the test's folder of the harness's program, the system's folders and Node's, and none of the owner's", () => {
    assert.equal(harnessEnvironment(HARNESS_SETUPS.claude, GIVEN).PATH, '/tmp/case/claude/programs:/usr/bin:/bin:/usr/sbin:/sbin:/opt/node/bin');
  });

  for (const [what, url] of [['the scripted model', 'model'], ['the proxy', 'proxy']]) {
    test(`${what} off loopback is refused, as the key would go there`, () => {
      assert.throws(() => harnessEnvironment(HARNESS_SETUPS.claude, { ...GIVEN, [url]: 'https://api.example.com' }), new RegExp(`${what} must be on loopback, 127.0.0.1, not https://api.example.com`));
    });
  }
});

describe("Claude Code's first start is answered in its own state", () => {
  test('its seeds accept the scripted key, the workspace and running without permission prompts', () => {
    const seeds = HARNESS_SETUPS.claude.seeds({ workspace: '/tmp/case/claude/workspace' });
    const state = JSON.parse(seeds['.claude/.claude.json']);
    assert.deepEqual(
      [state.hasCompletedOnboarding, state.bypassPermissionsModeAccepted, state.customApiKeyResponses.approved, state.projects['/tmp/case/claude/workspace'].hasTrustDialogAccepted],
      [true, true, [SCRIPTED_MODEL_KEY.slice(-20)], true],
    );
    assert.deepEqual(JSON.parse(seeds['.claude/settings.json']), { skipDangerousModePermissionPrompt: true });
  });
});

describe("Codex's first start is answered in its own state, with the board's door installed", () => {
  const SHIPPED = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "/path/to/agent-board/dist/codex-hooks/board-receive.mjs" --harness codex' }] }] } });
  const seeds = HARNESS_SETUPS.codex.seeds({ workspace: '/tmp/case/codex/workspace' }, { model: 'http://127.0.0.1:4791', door: '/tmp/door/codex-hooks', doorFile: (file) => (file === 'hooks.json' ? SHIPPED : undefined) });

  test('its configuration names the scripted model over the Responses interface at the given address, and trusts the workspace', () => {
    const configuration = seeds['.codex/config.toml'];
    for (const line of ['model = "scripted"', 'model_provider = "scripted"', 'base_url = "http://127.0.0.1:4791/v1"', 'wire_api = "responses"', '[projects."/tmp/case/codex/workspace"]', 'trust_level = "trusted"']) {
      assert.ok(configuration.split('\n').includes(line), `${line}\n${configuration}`);
    }
  });

  test("its hooks file is the door's, its commands naming the door's folder, as the README tells a user to install it", () => {
    assert.equal(JSON.parse(seeds['.codex/hooks.json']).hooks.SessionStart[0].hooks[0].command, 'node "/tmp/door/codex-hooks/board-receive.mjs" --harness codex');
  });

  test("its seeds refuse a hooks file that does not name the folder a user replaces, so the door is never installed unplaced", () => {
    const moved = SHIPPED.replaceAll('/path/to/agent-board/dist/codex-hooks', '/elsewhere/codex-hooks');
    assert.throws(() => HARNESS_SETUPS.codex.seeds({ workspace: '/tmp/case/codex/workspace' }, { model: 'http://127.0.0.1:4791', door: '/tmp/door/codex-hooks', doorFile: () => moved }), /does not name the folder .*\/path\/to\/agent-board\/dist\/codex-hooks/);
  });

  test("its state is in the test's folder", () => {
    assert.equal(harnessEnvironment(HARNESS_SETUPS.codex, { ...GIVEN, root: '/tmp/case/codex' }).CODEX_HOME, '/tmp/case/codex/home/.codex');
  });
});

describe('what a harness offers the flow is read from its row, true or the reason it is not offered', () => {
  test('every row says, of everything the flow asks about, that it is offered or why not', () => {
    for (const [name, setup] of Object.entries(HARNESS_SETUPS)) {
      for (const what of OFFERS) {
        const leftOut = leftOutUnlessOffered(setup, what);
        assert.ok(leftOut === false || leftOut.length > 0, `${name} says whether it offers ${what}`);
      }
    }
  });

  test('an offer is false where it is offered and its reason where it is not, as a case is left out', () => {
    const setup = { offers: { resume: true, continue: true, fork: 'no fork here', compactionMidTurn: true, compactionKeepingReceiver: true } };
    assert.deepEqual([leftOutUnlessOffered(setup, 'resume'), leftOutUnlessOffered(setup, 'fork')], [false, 'no fork here']);
  });

  test('a case of what a harness does in place of an offer is left out where the offer is made, naming it, and run where it is not', () => {
    const setup = { offers: { resume: true, fork: 'no fork here' } };
    assert.deepEqual([leftOutWhereOffered(setup, 'fork'), leftOutWhereOffered(setup, 'resume')], [false, 'the harness offers resume, which the flow holds it to instead']);
    assert.throws(() => leftOutWhereOffered({ offers: {} }, 'fork'), /fork/);
  });

  test('a row that does not say, or says neither true nor a reason, is refused rather than run', () => {
    for (const fork of [undefined, false, '', 1]) {
      assert.throws(() => leftOutUnlessOffered({ offers: { fork } }, 'fork'), /fork/);
    }
    assert.throws(() => leftOutUnlessOffered({}, 'fork'), /fork/);
  });

  test('an offer the flow does not ask about is refused', () => {
    assert.throws(() => leftOutUnlessOffered({ offers: { teleport: true } }, 'teleport'), /teleport/);
  });
});

describe('a harness is run where it can be kept in state of its own, and left out elsewhere with the reason', () => {
  const found = { platform: 'darwin', program: '/usr/local/bin/claude', terminal: terminalOn('/usr/local/bin/tmux') };
  test('on macOS, with the harness and tmux installed, it is run from where it was found', () => {
    assert.deepEqual(harnessHere('claude', found), { program: '/usr/local/bin/claude' });
  });
  test('on another platform it is left out, as no sandbox keeps it from the owner\'s home', () => {
    assert.deepEqual(harnessHere('claude', { ...found, platform: 'linux' }), { leftOut: "claude is run only where a sandbox keeps it from the owner's home, on macOS, not on linux" });
  });
  test('without tmux it is left out, naming tmux', () => {
    assert.deepEqual(harnessHere('claude', { ...found, terminal: terminalOn(undefined) }), { leftOut: "claude is run in a terminal, and tmux, which makes a terminal of the test's own, is not on the search path" });
  });
  test('where it is not installed it is left out, naming its program', () => {
    assert.deepEqual(harnessHere('claude', { ...found, program: undefined }), { leftOut: 'claude is not installed: no claude on the search path' });
  });
});

describe('a program is found on the search path as a shell finds it', () => {
  const executables = new Set(['/b/claude', '/c/claude']);
  test('the first folder holding it wins', () => {
    assert.equal(programOn('claude', '/a::/b:/c', (file) => executables.has(file)), '/b/claude');
  });
  test('none is found where no folder holds it, or there is no search path', () => {
    assert.deepEqual([programOn('pi', '/a:/b', (file) => executables.has(file)), programOn('claude', undefined, () => true)], [undefined, undefined]);
  });
});

describe('the command line that runs a harness', () => {
  test('runs the program in place of the shell, under env -i with exactly the variables given, each word quoted for the shell where it must be', () => {
    const line = commandLine({ program: '/bin/prog', args: ['--resume', "it's"], environment: { A: '1', B: 'two words' } });
    assert.equal(line, "exec /usr/bin/env -i A=1 'B=two words' /bin/prog --resume 'it'\\''s'");
  });
  test('runs it under the sandbox profile where one is given', () => {
    assert.equal(commandLine({ program: '/bin/prog', args: [], environment: {}, confinement: '(version 1)' }), "exec /usr/bin/sandbox-exec -p '(version 1)' /usr/bin/env -i /bin/prog");
  });
});

describe('the sandbox profile a harness runs under', () => {
  const OWN = ['/private/var/folders/t/case', '/private/var/folders/t/board'];
  const profileOf = (given) => sandboxProfile({ ownerHome: '/home/owner', own: OWN, readable: [], ports: [4791, 4792], ...given }).split('\n');
  const ruleOf = (line) => line.replace(/ ; .*$/, '');
  const rules = (given) => profileOf(given).map(ruleOf);
  const servicesAllowed = (lines) => lines.flatMap((line) => line.match(/^\(allow mach-lookup \(global-name "(.+)"\)\)$/)?.slice(1) ?? []);
  const before = (lines, earlier, later) => lines.indexOf(earlier) >= 0 && lines.indexOf(earlier) < lines.indexOf(later);

  test('it refuses every operation by default, so only what it then allows is open', () => {
    assert.deepEqual(profileOf({}).slice(0, 2), ['(version 1)', '(deny default)']);
  });

  test('each rule of what a harness needs of the system says why', () => {
    const systemRules = profileOf({}).filter((line) => !OWN.some((folder) => line.includes(folder)) && !/^\((version|deny default)/.test(line));
    assert.deepEqual(systemRules.filter((line) => !/ ; \S/.test(line)), []);
  });

  test("it reaches the system's log, notifications, user names and network settings, and no other service: not name resolution, the clipboard, the keychain or the owner's preferences", () => {
    assert.deepEqual(servicesAllowed(rules({})).sort(), [
      'com.apple.SystemConfiguration.configd', 'com.apple.diagnosticd', 'com.apple.logd', 'com.apple.system.notification_center', 'com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership',
    ]);
  });

  test("it connects to the loopback ports the test opened and to unix sockets in its own folders, and to nothing else, and serves on none", () => {
    const network = rules({}).filter((line) => line.includes('network'));
    assert.deepEqual(network, [
      '(allow network-outbound (remote unix-socket (subpath "/private/var/folders/t/case")))',
      '(allow network-outbound (remote unix-socket (subpath "/private/var/folders/t/board")))',
      '(allow network-outbound (remote ip "localhost:4791"))',
      '(allow network-outbound (remote ip "localhost:4792"))',
    ]);
  });

  test("it writes to its own folders, the null device and its own window, and reads and writes no other terminal, though it reads the rest of the system", () => {
    const lines = rules({});
    assert.deepEqual(lines.filter((line) => line.includes('file-write')), [
      '(allow file-read* file-write* (literal "/dev/tty"))',
      '(allow file-write* (literal "/dev/null"))',
      '(deny file-read-data file-write* (regex #"^/dev/ttys[0-9]+$"))',
      '(allow file-read* file-write* (subpath "/private/var/folders/t/case"))',
      '(allow file-read* file-write* (subpath "/private/var/folders/t/board"))',
    ]);
    assert.ok(before(lines, '(allow file-read*)', '(deny file-read-data file-write* (regex #"^/dev/ttys[0-9]+$"))'), lines.join('\n'));
  });

  test('a harness that serves on loopback, as its row asks, may bind and take connections on a loopback port, and still connects out only to the ports the test opened', () => {
    const lines = rules({ allowances: ['servesOnLoopback'] });
    assert.deepEqual(lines.filter((line) => /network-(bind|inbound)/.test(line)), ['(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))']);
    assert.deepEqual(lines.filter((line) => line.includes('network-outbound (remote ip')), ['(allow network-outbound (remote ip "localhost:4791"))', '(allow network-outbound (remote ip "localhost:4792"))']);
  });

  test('a harness that opens terminals, as its row asks, may open one and use the terminals it opened, and no other, the allowance following the denial of every other terminal', () => {
    const lines = rules({ allowances: ['opensTerminals'] });
    const own = '(allow file-read-data file-write-data (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))';
    assert.ok(lines.includes('(allow pseudo-tty)') && lines.includes('(allow file-read-data file-write-data file-ioctl (literal "/dev/ptmx"))'), lines.join('\n'));
    assert.ok(before(lines, '(deny file-read-data file-write* (regex #"^/dev/ttys[0-9]+$"))', own), lines.join('\n'));
  });

  test('a harness whose row asks for nothing beyond the base may serve on no port and open no terminal', () => {
    assert.deepEqual(rules({}).filter((line) => /network-(bind|inbound)|pseudo-tty|ptmx|extension/.test(line)), []);
  });

  test('an allowance no row may ask for is refused, naming those it may', () => {
    assert.throws(() => profileOf({ allowances: ['everyTerminal'] }), /there is no allowance "everyTerminal": a row may ask for servesOnLoopback, opensTerminals/);
  });

  test('it runs ps outside the sandbox, which refuses a setuid program', () => {
    assert.ok(rules({}).includes('(allow process-exec (literal "/bin/ps") (with no-sandbox))'));
  });

  test("it reads nothing in the owner's home, though it reads the rest of the system", () => {
    const lines = rules({});
    assert.ok(before(lines, '(allow file-read*)', '(deny file-read* (subpath "/home/owner"))'), lines.join('\n'));
  });

  test("a harness installed in the owner's home is readable there, with only the names of the folders above it", () => {
    const opened = rules({ readable: ['/home/owner/.local/bin/claude', '/home/owner/.local/share/claude/v1'] });
    const fromHome = opened.slice(opened.indexOf('(deny file-read* (subpath "/home/owner"))') + 1).filter((line) => line.startsWith('(allow file-read'));
    assert.deepEqual(fromHome.slice(0, 7), [
      '(allow file-read* (subpath "/home/owner/.local/bin/claude"))',
      '(allow file-read* (subpath "/home/owner/.local/share/claude/v1"))',
      ...['/home/owner', '/home/owner/.local', '/home/owner/.local/bin', '/home/owner/.local/share', '/home/owner/.local/share/claude'].map((folder) => `(allow file-read-metadata (literal "${folder}"))`),
    ]);
  });

  test("Node installed in the owner's home is readable there, as a version manager installs it", () => {
    assert.ok(rules({ readable: ['/home/owner/.nvm/versions/node/v24.8.0/bin'] }).includes('(allow file-read* (subpath "/home/owner/.nvm/versions/node/v24.8.0/bin"))'));
  });

  test('a harness, its package or Node installed outside the owner\'s home needs no allowance, as everything outside the home is readable', () => {
    assert.deepEqual(profileOf({ readable: ['/opt/homebrew/bin/claude', '/opt/homebrew/Cellar/node/24.8.0/bin', '/private/tmp/checkout'] }), profileOf({}));
  });

  test("the test's own folder in the owner's home is read and written, with the names of the folders above it, as its allowances follow the home's denial", () => {
    const lines = sandboxProfile({ ownerHome: '/home/owner', own: ['/home/owner/.cache/case'], readable: [], ports: [] }).split('\n').map(ruleOf);
    const homeDenied = '(deny file-read* (subpath "/home/owner"))';
    for (const allowance of ['(allow file-read* file-write* (subpath "/home/owner/.cache/case"))', '(allow file-read-metadata (literal "/home/owner"))', '(allow file-read-metadata (literal "/home/owner/.cache"))']) {
      assert.ok(before(lines, homeDenied, allowance), `${allowance}\n${lines.join('\n')}`);
    }
  });
});

describe('the files a program is reached through', () => {
  const links = (table) => (file) => table[file];

  test('a program that is no link is its folder alone', () => {
    assert.deepEqual(installedFiles('/opt/claude/claude', links({})), ['/opt/claude']);
  });

  test("a program in a bin folder is the installation above it, which holds what the program loads", () => {
    assert.deepEqual(installedFiles('/opt/homebrew/Cellar/node/24.8.0/bin/node', links({})), ['/opt/homebrew/Cellar/node/24.8.0']);
  });

  test('a program reached through links, relative or absolute, is each link and the folder of the file they end at', () => {
    const table = { '/home/o/.local/bin/claude': '../share/claude/versions/2', '/home/o/.local/share/claude/versions/2': '/home/o/.local/share/claude/real/claude' };
    assert.deepEqual(installedFiles('/home/o/.local/bin/claude', links(table)), ['/home/o/.local/bin/claude', '/home/o/.local/share/claude/versions/2', '/home/o/.local/share/claude/real']);
  });

  test('a link to a folder on the path is followed as the system follows it, as an installer pointing a current folder at a version does', () => {
    const table = { '/home/o/.local/bin/codex': '/home/o/.codex/packages/current/bin/codex', '/home/o/.codex/packages/current': '0.170.0' };
    assert.deepEqual(installedFiles('/home/o/.local/bin/codex', links(table)), ['/home/o/.local/bin/codex', '/home/o/.codex/packages/current', '/home/o/.codex/packages/0.170.0']);
  });

  test('links that go round are refused, as the system refuses them', () => {
    assert.throws(() => installedFiles('/a/prog', links({ '/a/prog': '/b/prog', '/b/prog': '/a/prog' })), /more than 32 links/);
  });
});
