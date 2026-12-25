/**
 * Each harness's door that is a folder its harness loads, by the harness's row name, built as
 * `dist/<folder>/`: the `files` it names from `plugins/<harness>/`, and the one-file builds of its
 * `commands` and of `board`, which a command starts a local board's forwarder from. The files are a
 * closed list, so a stray file beside them is never built.
 *
 * @type {Readonly<Record<string, Readonly<{ folder: string, files: readonly string[], commands: readonly string[] }>>>}
 */
export const DOORS = Object.freeze({
  agy: door({ folder: 'agy-plugin', files: ['plugin.json', 'hooks.json', 'rules/AGENTS.md'], commands: ['board-agy-hook', 'board-receive', 'board-turn'] }),
  codex: door({ folder: 'codex-hooks', files: ['hooks.json'], commands: ['board-receive', 'board-read', 'board-state', 'board-turn'] }),
  claude: door({ folder: 'claude-plugin', files: ['.claude-plugin/plugin.json', 'hooks/hooks.json'], commands: ['board-read', 'board-receive', 'board-state', 'board-turn'] }),
  pi: door({ folder: 'pi-extension', files: ['board-extension.mjs'], commands: ['board-receive', 'board-read', 'board-state', 'board-turn'] }),
});

function door({ folder, files, commands }) {
  return Object.freeze({ folder, files: Object.freeze(files), commands: Object.freeze(['board', ...commands]) });
}

/** Whether a door's source is a module, which the build makes into one file, as it does a command, so that it may import the board's source; every other source is copied as it is. */
export const isDoorModule = (file) => file.endsWith('.mjs');
