import type { IdentifierIndex, IdentifierRegistry } from './identifiers.js';

/**
 * Cross-reference scan (S19-DR-051): every identifier-shaped token in the demo content must be
 * declared in identifiers.yaml, with the declared spelling and case. Works on raw text, so it
 * also covers IDs inside Confluence storage XML, CSV cells and YAML comments.
 */

export type IssueCode =
  | 'REGISTRY_INVALID'
  | 'UNDECLARED_IDENTIFIER'
  | 'IDENTIFIER_CASE_MISMATCH'
  | 'FILE_MISSING'
  | 'CONTENT_INVALID'
  | 'SOD_VIOLATION';

export type ValidationIssue = {
  code: IssueCode;
  file: string;
  line: number | null;
  message: string;
};

/** Content files keyed by repo-relative path. */
export type ContentFiles = ReadonlyMap<string, string>;

export type ValidationContext = { files: ContentFiles; registry: IdentifierRegistry };

/** A content check that runs after the registry parsed. */
export type ContentCheck = (ctx: ValidationContext) => ValidationIssue[];

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Prefixes (text before the first hyphen) of the declared identifiers, e.g. `NCR`, `SQ`. */
export function identifierPrefixes(index: IdentifierIndex): string[] {
  const prefixes = new Set<string>();
  for (const id of index.keys()) {
    const prefix = id.split('-')[0];
    if (prefix !== undefined && prefix !== id) prefixes.add(prefix);
  }
  return [...prefixes].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/**
 * Tokens that start with a declared prefix in upper case. The body accepts any case so that a
 * miscased tail (`SUP-Acme-SITE-01`) is reported rather than silently truncated. Tokens are not
 * matched after a letter, digit or hyphen, so `pos-fx-ncr-204` labels are left to the record
 * checks.
 */
export function tokenPattern(prefixes: readonly string[]): RegExp {
  const alt = prefixes.map(escape).join('|');
  return new RegExp(
    `(?<![A-Za-z0-9_\\-])(?:${alt})-[A-Za-z0-9]+(?:[-./][A-Za-z0-9]+)*(?![A-Za-z0-9_])`,
    'g',
  );
}

function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function scanFile(file: string, text: string, index: IdentifierIndex): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const lower = new Map([...index.keys()].map((id) => [id.toLowerCase(), id]));
  for (const m of text.matchAll(tokenPattern(identifierPrefixes(index)))) {
    const token = m[0];
    if (index.has(token)) continue;
    const declared = lower.get(token.toLowerCase());
    issues.push(
      declared === undefined
        ? {
            code: 'UNDECLARED_IDENTIFIER',
            file,
            line: lineOf(text, m.index),
            message: `${token} is not declared in identifiers.yaml`,
          }
        : {
            code: 'IDENTIFIER_CASE_MISMATCH',
            file,
            line: lineOf(text, m.index),
            message: `${token} must be written ${declared}`,
          },
    );
  }
  // Declared IDs written entirely in another case (`ncr-204`) outside label context.
  for (const id of index.keys()) {
    const re = new RegExp(
      `(?<![A-Za-z0-9_\\-])${escape(id)}(?![A-Za-z0-9_]|[-./][A-Za-z0-9])`,
      'gi',
    );
    for (const m of text.matchAll(re)) {
      // Exact, or starting with the declared prefix and so already reported by the token scan.
      if (m[0] === id || m[0].startsWith(`${id.split('-')[0] ?? ''}-`)) continue;
      issues.push({
        code: 'IDENTIFIER_CASE_MISMATCH',
        file,
        line: lineOf(text, m.index),
        message: `${m[0]} must be written ${id}`,
      });
    }
  }
  return issues;
}

export function scanFiles(files: ContentFiles, index: IdentifierIndex): ValidationIssue[] {
  return [...files].flatMap(([file, text]) => scanFile(file, text, index));
}
