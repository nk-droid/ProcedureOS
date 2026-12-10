/**
 * WHATWG `URL` constructor for `@procedureos/contracts` builds (S02-DR-142 `zHttpsUrl`). URL parsing
 * is deterministic and I/O-free, and the global exists in every target runtime (browsers, Node,
 * Forge), so S01-DR-007 does not ban it. Only the members contracts read are declared. The
 * typecheck config gets the full type from `@types/node` instead, which is why this file is
 * included by `tsconfig.build.json` only.
 */
interface URL {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
}

declare var URL: {
  prototype: URL;
  new (url: string, base?: string): URL;
};
