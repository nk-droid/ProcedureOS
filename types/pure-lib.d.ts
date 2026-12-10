/**
 * Type-only shims for pure packages (S01-DR-005/007). Third-party declarations (zod) reference the
 * `URL` type; pure packages compile with `lib: ES2023` and no Node/DOM types, so only the
 * interface is declared — there is no `URL` constructor, keeping `new URL()` unavailable.
 */
interface URL {
  readonly href: string;
}
