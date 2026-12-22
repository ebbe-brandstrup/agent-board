/**
 * Each harness's door that is a folder its harness loads, by the harness's row name: the build writes
 * it as `dist/<folder>/`, holding every file of `plugins/<harness>/` as it is, and the one-file builds
 * of the commands its harness runs and of `board`, which a command starts a local board's forwarder
 * from and looks for beside itself. A new door is a new entry and a new folder of sources.
 *
 * @type {Readonly<Record<string, Readonly<{ folder: string, commands: readonly string[] }>>>}
 */
export const DOORS = Object.freeze({
  agy: door({ folder: 'agy-plugin', commands: ['board-agy-hook', 'board-receive'] }),
  claude: door({ folder: 'claude-plugin', commands: ['board-receive', 'board-state'] }),
});

function door({ folder, commands }) {
  return Object.freeze({ folder, commands: Object.freeze(['board', ...commands]) });
}
