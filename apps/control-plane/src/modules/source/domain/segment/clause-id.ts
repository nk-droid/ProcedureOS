import {
  CLAUSE_ID_PATTERN_MAX_LENGTH,
  EXPLICIT_CLAUSE_ID_MAX_LENGTH,
} from '@procedureos/contracts';
import { RE2JS } from 're2js';

/**
 * Explicit clause identifiers (S04-DR-030), matched with RE2 so a per-source pattern runs in
 * linear time and cannot backtrack catastrophically.
 *
 * RE2 has no lookahead, so the default pattern consumes the delimiter the spec's `(?=…)` only
 * peeks at, and returns the identifier as capture group 1; matching is anchored at the start of
 * the text, as the spec's `^` is, and finds the same identifier. It also accepts the identifier
 * in square brackets, the Northstar SOP's "bracketed heading prefix" (S19 design §3.6).
 */
export const DEFAULT_CLAUSE_ID_PATTERN =
  '^\\[?((?:[A-Z][A-Z0-9]{1,9}-\\d+(?:\\.\\d+){0,5}[a-z]?|\\d+(?:\\.\\d+){1,5}[a-z]?))\\]?(?:[\\s:.)\\-–]|$)';

export type ClauseIdMatcher = {
  /** The identifier at the start of `text`, if any. */
  readonly match: (text: string) => string | undefined;
};

export type ClauseIdPatternResult =
  | { readonly ok: true; readonly matcher: ClauseIdMatcher }
  | { readonly ok: false; readonly code: 'CUSTOM:CLAUSE_PATTERN_INVALID' };

const INVALID = { ok: false, code: 'CUSTOM:CLAUSE_PATTERN_INVALID' } as const;

/**
 * Compiles a per-source pattern, or the default: at most 200 characters, valid RE2 (so no
 * backreferences, lookahead or lookbehind) and at most one capturing group. With one group the
 * group is the identifier, else the whole match; matching is anchored at the start of the text.
 * An empty or over-long (> 64) identifier counts as none.
 */
export function compileClauseIdPattern(
  pattern: string = DEFAULT_CLAUSE_ID_PATTERN,
): ClauseIdPatternResult {
  if (pattern.length === 0 || pattern.length > CLAUSE_ID_PATTERN_MAX_LENGTH) return INVALID;
  let re: RE2JS;
  try {
    re = RE2JS.compile(pattern);
  } catch {
    return INVALID;
  }
  const groups = re.groupCount();
  if (groups > 1) return INVALID;
  return {
    ok: true,
    matcher: {
      match(text) {
        const matcher = re.matcher(text);
        if (!matcher.lookingAt()) return undefined;
        const id = (matcher.group(groups) ?? '').trim();
        return id === '' || id.length > EXPLICIT_CLAUSE_ID_MAX_LENGTH ? undefined : id;
      },
    },
  };
}
