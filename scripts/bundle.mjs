import path from 'node:path';

/**
 * A module written as CommonJS, such as the NATS client's signing library, asks for Node's own
 * modules with `require`, which an ES module bundle does not define; each file defines it first.
 */
const REQUIRE = "import { createRequire as __boardRequire } from 'node:module'; const require = __boardRequire(import.meta.url);";

/**
 * The esbuild options that build each of `entryPoints` into one file that runs on Node with nothing
 * installed beside it, written to `outdir` under its path below `outbase`. Every build of a command or
 * of a door's module takes them, so a door the suites build from the source is the file the build
 * writes. The files are returned, not written, and depend on nothing but the package under `root`,
 * whatever folder the build runs from.
 *
 * @param {{ root: string, entryPoints: string[], outdir: string, outbase?: string }} build
 */
export function bundleOptions({ root, entryPoints, outdir, outbase }) {
  return {
    absWorkingDir: root,
    entryPoints,
    outdir,
    ...(outbase === undefined ? {} : { outbase }),
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    legalComments: 'none',
    banner: { js: REQUIRE },
    logLevel: 'warning',
    write: false,
  };
}

/** @returns {string} the folder of a door's sources: `plugins/<harness>` under `root` */
export const doorSources = (root, harness) => path.join(root, 'plugins', harness);
