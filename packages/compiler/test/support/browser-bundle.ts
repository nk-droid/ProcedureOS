import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/**
 * Builds a package entry the way `build:browser` does (platform browser, ES2022, dependencies
 * inlined) but in memory, so tests can inspect the bundle and run it without a prior build.
 */
export type BrowserBundle = {
  readonly code: string;
  /** Every module the bundle inlined, as esbuild reports it. */
  readonly inputs: readonly string[];
  /** Imports the bundle as an ES module, isolated from the source build's module instances. */
  load<T>(): Promise<T>;
};

export async function buildBrowserBundle(entry: URL): Promise<BrowserBundle> {
  const result = await build({
    entryPoints: [fileURLToPath(entry)],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    conditions: ['@procedureos/source'],
    minify: true,
    legalComments: 'none',
    metafile: true,
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0]?.text ?? '';
  return {
    code,
    inputs: Object.keys(result.metafile.inputs),
    load: <T>() =>
      import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`) as Promise<T>,
  };
}
