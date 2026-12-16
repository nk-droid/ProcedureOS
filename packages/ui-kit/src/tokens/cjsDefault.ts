/**
 * The default export of a CommonJS module, however the bundler handed it over.
 *
 * `@atlaskit/icon/core/*` glyphs ship as CommonJS only (`exports.default` with `__esModule`). This
 * package is an ES module (`"type": "module"`), so the production bundle (Vite 8, Rolldown) follows
 * Node semantics for a default import and yields the whole `module.exports`, `{ default: Icon }`,
 * while Vitest hands over the component itself. Rendering the object crashes React (error #130)
 * and, with it, the whole Custom UI page. Unwrap in both cases.
 */
export function cjsDefault<T>(imported: T | { readonly default: T }): T {
  if (typeof imported === 'object' && imported !== null && 'default' in imported) {
    return imported.default;
  }
  return imported;
}
