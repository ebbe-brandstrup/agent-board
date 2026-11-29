#!/usr/bin/env node
/**
 * Builds each command into one file under `dist/` that other tools can vendor, with nothing to
 * install beside it but Node: `node scripts/build.mjs`. With `--check`, writes nothing and exits 1
 * where a file in `dist/` is not what the source builds to now, naming it, so the files a commit
 * holds are known to be the build of that commit's source.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COMMANDS = ['board', 'board-receive', 'board-read'];

const options = {
  entryPoints: COMMANDS.map((name) => path.join(ROOT, 'bin', `${name}.mjs`)),
  outdir: path.join(ROOT, 'dist'),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'none',
  logLevel: 'warning',
};

if (process.argv.includes('--check')) {
  const { outputFiles } = await build({ ...options, write: false });
  const stale = [];
  for (const { path: file, text } of outputFiles) {
    if ((await readFile(file, 'utf8').catch(() => undefined)) !== text) stale.push(path.relative(ROOT, file));
  }
  if (stale.length > 0) {
    console.error(`not the build of the source; run node --run build: ${stale.join(', ')}`);
    process.exit(1);
  }
} else {
  await build(options);
}
