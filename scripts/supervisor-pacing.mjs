/**
 * How a supervisor's recipe, one code block of a document, paces the restarts of the forwarder it
 * keeps running, read from the block's lines as `supervisedForwarderFindings` judges them. Pure:
 * each takes the block's lines and the forwarder lease, and answers its problems, one phrase each,
 * empty where the recipe paces its restarts at least one lease apart and never gives up.
 */

/** What launchd does by default between two starts of a job, in milliseconds. */
const LAUNCHD_DEFAULT_THROTTLE_MS = 10_000;
/** What systemd does by default where a unit gives no `RestartSec=`. */
const SYSTEMD_DEFAULT_RESTART_MS = 100;

/**
 * @param {string[]} lines a systemd unit's lines
 * @param {number} lease the forwarder lease, in milliseconds
 * @returns {string[]} where it does not give `Restart=always` or `Restart=on-failure`, a
 *   `RestartSec=` of at least `lease` (systemd's default is 100 ms), or `StartLimitIntervalSec=0`
 *   in its `[Unit]` section, a problem for each; and one for a `RestartSec=` it cannot read
 */
export function systemdPacingProblems(lines, lease) {
  const settings = systemdSettings(lines);
  return [...systemdRestartProblems(settings, lease), ...systemdStartLimitProblems(lines)];
}

/**
 * @param {string[]} lines a systemd unit's lines
 * @returns {string[]} a problem where it does not give `StartLimitIntervalSec=0` in its `[Unit]`
 *   section: systemd limits every start of a unit, however it was started
 */
export function systemdStartLimitProblems(lines) {
  return systemdSettings(lines).get('Unit.StartLimitIntervalSec') === '0' ? [] : ["gives up on it once systemd's start limit is hit, as by starts refused forwarder-running while another forwarder's lease is live; give StartLimitIntervalSec=0 in its [Unit] section"];
}

function systemdRestartProblems(settings, lease) {
  const restart = settings.get('Service.Restart');
  const restartSec = settings.get('Service.RestartSec');
  const restartMs = restartSec === undefined ? SYSTEMD_DEFAULT_RESTART_MS : systemdMilliseconds(restartSec);
  return [
    ...(['always', 'on-failure'].includes(restart) ? [] : ['does not start it again when it ends; give Restart=always or Restart=on-failure']),
    ...(restartMs === undefined ? [`has a RestartSec= this check cannot read, ${restartSec}; give it as a number of seconds, or with a unit such as 10s`] : []),
    ...(restartMs !== undefined && restartMs < lease ? [soonerThanTheLease(lease, restartSec === undefined ? `systemd's default of ${restartMs} ms` : `${restartMs} ms`, 'give RestartSec= of at least that')] : []),
  ];
}

function soonerThanTheLease(lease, after, give) {
  return `restarts it sooner than a forwarder lease (${lease} ms), after ${after}, so each start is refused forwarder-running while the last one's lease is live; ${give}`;
}

/** Each `key=value` line of a unit's code block, keyed by its section and key, as `Service.Restart`; a key given again keeps its last value, as systemd does. */
function systemdSettings(lines) {
  const settings = new Map();
  let section;
  for (const line of lines) {
    const header = line.match(/^\[([A-Za-z]+)\]$/);
    const setting = line.match(/^([A-Za-z]+)\s*=\s*(.*)$/);
    if (header) section = header[1];
    else if (setting) settings.set(`${section}.${setting[1]}`, setting[2].trim());
  }
  return settings;
}

const SYSTEMD_UNIT_MS = new Map([
  ...['us', 'usec'].map((unit) => [unit, 0.001]),
  ...['ms', 'msec'].map((unit) => [unit, 1]),
  ...['', 's', 'sec', 'second', 'seconds'].map((unit) => [unit, 1000]),
  ...['m', 'min', 'minute', 'minutes'].map((unit) => [unit, 60_000]),
  ...['h', 'hr', 'hour', 'hours'].map((unit) => [unit, 3_600_000]),
]);

/** A systemd time span, such as `10`, `10s` or `1min 30s`, in milliseconds; undefined for any other text. */
function systemdMilliseconds(span) {
  const compact = span.replace(/\s+/g, '');
  const parts = compact.match(/\d+(?:\.\d+)?[a-z]*/g) ?? [];
  if (parts.length === 0 || parts.join('') !== compact) return undefined;
  let total = 0;
  for (const part of parts) {
    const [, amount, unit] = part.match(/^(\d+(?:\.\d+)?)([a-z]*)$/);
    if (!SYSTEMD_UNIT_MS.has(unit)) return undefined;
    total += Number(amount) * SYSTEMD_UNIT_MS.get(unit);
  }
  return total;
}

/**
 * @param {string[]} lines a launchd job's lines
 * @param {number} lease the forwarder lease, in milliseconds
 * @returns {string[]} where it does not give `KeepAlive` as `<true/>` on the line after its key, or
 *   gives a `ThrottleInterval` under `lease` (launchd's default is ten seconds), a problem for each;
 *   and one for a `ThrottleInterval` that is not one `<integer>` line after its key
 */
export function launchdPacingProblems(lines, lease) {
  const keepAliveAt = lines.indexOf('<key>KeepAlive</key>');
  const throttleAt = lines.indexOf('<key>ThrottleInterval</key>');
  const throttle = throttleAt === -1 ? undefined : (lines[throttleAt + 1] ?? '');
  const throttleSeconds = throttle?.match(/^<integer>(\d+)<\/integer>$/)?.[1];
  const throttleMs = throttle === undefined ? LAUNCHD_DEFAULT_THROTTLE_MS : throttleSeconds === undefined ? undefined : Number(throttleSeconds) * 1000;
  return [
    ...(keepAliveAt !== -1 && lines[keepAliveAt + 1] === '<true/>' ? [] : ['does not start it again when it ends; give KeepAlive as <true/>']),
    ...(throttleMs === undefined ? [`has a ThrottleInterval this check cannot read, ${throttle}; give it as one <integer> line of seconds`] : []),
    ...(throttleMs !== undefined && throttleMs < lease ? [soonerThanTheLease(lease, `${throttleMs} ms`, 'give no ThrottleInterval, or one of at least that')] : []),
  ];
}
