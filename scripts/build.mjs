#!/usr/bin/env node
/**
 * Builds each command into one file under `dist/` that other tools can vendor, with nothing to
 * install beside it but Node: `node scripts/build.mjs`. With `--check`, writes nothing and exits 1
 * where `dist/` is not what the source builds to now, naming each file that differs, is missing or
 * is not one the build makes, so the files a commit holds are known to be the build of that
 * commit's source.
 */
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { COMMANDS } from './commands.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');

/**
 * A module written as CommonJS, such as the NATS client's signing library, asks for Node's own
 * modules with `require`, which an ES module bundle does not define; each file defines it first.
 */
const REQUIRE = "import { createRequire as __boardRequire } from 'node:module'; const require = __boardRequire(import.meta.url);";

const options = {
  entryPoints: COMMANDS.map((name) => path.join(ROOT, 'bin', `${name}.mjs`)),
  outdir: DIST,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'none',
  banner: { js: REQUIRE },
  logLevel: 'warning',
};

if (process.argv.includes('--check')) {
  const { outputFiles } = await build({ ...options, write: false });
  const stale = [];
  for (const { path: file, text } of outputFiles) {
    if ((await readFile(file, 'utf8').catch(() => undefined)) !== text) stale.push(path.relative(ROOT, file));
  }
  const built = new Set(outputFiles.map(({ path: file }) => path.basename(file)));
  for (const name of await readdir(DIST).catch(() => [])) if (!built.has(name)) stale.push(path.join('dist', name));
  if (stale.length > 0) {
    console.error(`not the build of the source; run node --run build: ${stale.join(', ')}`);
    process.exit(1);
  }
} else {
  await rm(DIST, { recursive: true, force: true });
  await build(options);
}
