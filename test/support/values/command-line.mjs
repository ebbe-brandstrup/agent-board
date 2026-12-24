import path from 'node:path';

/**
 * The shell command line that runs `program` with `args` in exactly the environment `environment`,
 * inheriting no variable, under `confinement` where it is given: a macOS sandbox profile
 * (`sandboxProfile`) the program and every process it starts run under. The line replaces the shell
 * that runs it (`exec`), so the program has the shell's process id whatever the shell: bash does
 * that with a single command of its own accord, and dash does not.
 *
 * @param {{ program: string, args: string[], environment: Record<string, string>, confinement?: string }} run
 * @returns {string}
 */
export function commandLine({ program, args, environment, confinement }) {
  const confined = confinement === undefined ? [] : ['/usr/bin/sandbox-exec', '-p', confinement];
  const variables = Object.entries(environment).map(([name, value]) => `${name}=${value}`);
  return ['exec', ...[...confined, '/usr/bin/env', '-i', ...variables, program, ...args].map(shellWord)].join(' ');
}

/** `word` as one word of a POSIX shell's command line. */
export const shellWord = (word) => (/^[\w./:@=,+-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

/**
 * What a harness is measured to need of the system, each rule with why, by kind of operation. Claude
 * Code, pi, Codex and agy were each run with every operation reported, and these are the kinds of
 * operation they used, narrowed to what reaches nothing of the owner's.
 */
const SYSTEM_ALLOWANCES = [
  ['(allow process-fork process-exec* process-exec-interpreter)', 'it runs its tools, its shells and its hooks'],
  ['(allow signal (target same-sandbox))', 'it ends the processes it started, which run under this profile too'],
  ['(allow sysctl-read)', "it reads the system's facts: its version, its processors and the process table"],
  ['(allow file-read*)', 'it reads the system, and its own installation and Node outside the home'],
  ['(allow file-read* file-write* (literal "/dev/tty"))', "its window, by the name each process's own terminal has"],
  ['(allow file-ioctl (regex #"^/dev/ttys[0-9]+$"))', 'it sets up the terminal it was started in, which is not marked its own, so the rule cannot name it narrower; it reaches only a terminal the process already holds, since it can open no other by name'],
  ['(allow file-write* (literal "/dev/null"))', 'output a program discards'],
  ['(allow ipc-posix-shm-read-data (ipc-posix-name "apple.shm.notification_center"))', "the system's notifications, as of a change of time zone"],
];

/**
 * What a harness may need of the system beyond what every harness is given, each a set of rules
 * with why, by the name its row asks for it by (`sandbox` in `HARNESS_SETUPS`). Each follows the
 * denials, so it narrows them. Measured on agy 1.6.3, the one harness that asks for them.
 */
const ALLOWANCES = Object.freeze({
  servesOnLoopback: [
    ['(allow network-bind (local ip "localhost:*"))', 'it serves its language server on a loopback port it picks, which no setting of its names; any program on this machine can then connect to that port, and the harness can take any free loopback port another program expects'],
    ['(allow network-inbound (local ip "localhost:*"))', 'it takes connections on the port it serves'],
  ],
  opensTerminals: [
    ['(allow pseudo-tty)', 'it opens a terminal for each command it runs'],
    ['(allow file-read-data file-write-data file-ioctl (literal "/dev/ptmx"))', 'the device it opens a terminal from'],
    ['(allow file-read-data file-write-data (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))', 'a terminal it opened itself, which the system marks as its own, and no other'],
  ],
});

/**
 * The system services a harness may reach, each with why, from the same measurement; every other
 * service is refused. The harnesses also used services that hold the owner's state, which each was
 * then seen to run without: the owner's preferences, keychain and login, the registry of the owner's
 * applications, the watch on the owner's files, analytics and keeping the machine awake. Name
 * resolution, which they also used, is refused too, as every address a harness needs is loopback's,
 * and a lookup would leave the machine. The owner's clipboard is among the refused.
 */
const SYSTEM_SERVICES = [
  ['com.apple.logd', 'the system log every program writes to'],
  ['com.apple.diagnosticd', 'the system log every program writes to'],
  ['com.apple.system.notification_center', "the system's notifications"],
  ['com.apple.system.opendirectoryd.libinfo', 'the names of users and groups'],
  ['com.apple.system.opendirectoryd.membership', 'the names of users and groups'],
  ['com.apple.SystemConfiguration.configd', "the network's settings"],
];

/**
 * The programs a harness may run outside the sandbox, each with why. A sandbox refuses to run a
 * setuid program, and `ps` is one on macOS; it only reads the process table.
 */
const UNSANDBOXED_PROGRAMS = [
  ['/bin/ps', "the board's doors read a process's parent and arguments through it, as Codex reads its own server's"],
];

/**
 * A macOS sandbox profile that refuses a harness every operation but those it is measured to need
 * (`SYSTEM_ALLOWANCES`, `SYSTEM_SERVICES`, `UNSANDBOXED_PROGRAMS`), and keeps those from the owner's
 * things: it may write, and connect to a unix socket, only in the test's own folders `own`, the null
 * device and its own window; read and write no other terminal; connect to nothing on the network but
 * the loopback `ports` the test opened, and serve on none; reach no system service off the list; and read nothing under `ownerHome` but `own` and
 * the folders in `readable`, with only the names of the folders above those, but for what each of
 * `allowances` adds (`ALLOWANCES`). Anything outside the
 * home it may read, so a folder in `readable` outside the home needs nothing and is left out. Rules
 * later in a profile win, so each allowance follows the denial it narrows. Every path is as the
 * system resolves it, as the sandbox matches resolved paths.
 *
 * @param {{ ownerHome: string, own: string[], readable: string[], ports: number[] }} given `ownerHome`
 *   the home of the user the tests run as; `own` the folders the test made for the harness and its
 *   board; `readable` the files and folders the harness, its door and Node are installed as; `ports`
 *   the loopback ports of the servers the test started for the harness, the scripted model and the
 *   proxy, so no service of the owner's on loopback is reached; `allowances` the names of what the
 *   harness needs beyond the base, from its row
 * @returns {string}
 * @throws {Error} where `allowances` names one no row may ask for
 */
export function sandboxProfile({ ownerHome, own, readable, ports, allowances = [] }) {
  const unknown = allowances.find((name) => !Object.hasOwn(ALLOWANCES, name));
  if (unknown !== undefined) throw new Error(`there is no allowance ${JSON.stringify(unknown)}: a row may ask for ${Object.keys(ALLOWANCES).join(', ')}`);
  const inHome = readable.filter((folder) => isWithin(folder, ownerHome));
  const above = [...new Set([...inHome, ...own].flatMap((folder) => foldersBetween(ownerHome, folder)))];
  return [
    '(version 1)',
    '(deny default)',
    ...SYSTEM_ALLOWANCES.map(([rule, reason]) => `${rule} ; ${reason}`),
    '(deny file-read-data file-write* (regex #"^/dev/ttys[0-9]+$")) ; another terminal of the owner\'s',
    `(deny file-read* (subpath ${quoted(ownerHome)})) ; the owner's home`,
    ...SYSTEM_SERVICES.map(([name, reason]) => `(allow mach-lookup (global-name ${quoted(name)})) ; ${reason}`),
    ...UNSANDBOXED_PROGRAMS.map(([program, reason]) => `(allow process-exec (literal ${quoted(program)}) (with no-sandbox)) ; ${reason}`),
    ...inHome.map((folder) => `(allow file-read* (subpath ${quoted(folder)}))`),
    ...above.map((folder) => `(allow file-read-metadata (literal ${quoted(folder)}))`),
    ...own.map((folder) => `(allow file-read* file-write* (subpath ${quoted(folder)}))`),
    ...own.map((folder) => `(allow network-outbound (remote unix-socket (subpath ${quoted(folder)})))`),
    ...ports.map((port) => `(allow network-outbound (remote ip "localhost:${port}")) ; a server the test started for it`),
    ...allowances.flatMap((name) => ALLOWANCES[name]).map(([rule, reason]) => `${rule} ; ${reason}`),
  ].join('\n');
}

const isWithin = (folder, outer) => folder === outer || folder.startsWith(`${outer}${path.sep}`);

/** Every folder between `outer`, included, and `inner`, left out, where `inner` is in `outer`. */
function foldersBetween(outer, inner) {
  const folders = [];
  for (let folder = path.dirname(inner); isWithin(folder, outer) && folder !== path.dirname(folder); folder = path.dirname(folder)) folders.unshift(folder);
  return folders;
}

const quoted = (text) => JSON.stringify(text);
