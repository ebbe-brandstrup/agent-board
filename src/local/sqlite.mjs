/**
 * SQLite's extended result codes for a file another connection holds: `SQLITE_BUSY` and
 * `SQLITE_LOCKED`, and their extended forms for recovery, a snapshot and a shared cache.
 */
export const HELD_CODES = Object.freeze([5, 6, 261, 262, 517]);

/**
 * Loads `node:sqlite` without the ExperimentalWarning Node prints on its first load, so a `board`
 * command keeps its standard error clean for the agents that read it. Only that warning is held
 * back; any other warning is printed as usual.
 *
 * @returns {Promise<typeof import('node:sqlite')>}
 */
export async function loadSqlite() {
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning, ...rest) => {
    if (isSqliteWarning(warning, rest[0])) return undefined;
    return emitWarning.call(process, warning, ...rest);
  };
  try {
    return await import('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
}

function isSqliteWarning(warning, typeOrOptions) {
  const type = typeof typeOrOptions === 'string' ? typeOrOptions : typeOrOptions?.type ?? warning?.name;
  return type === 'ExperimentalWarning' && String(warning?.message ?? warning).startsWith('SQLite');
}
