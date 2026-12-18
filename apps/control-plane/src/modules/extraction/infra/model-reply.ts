import { sha256Of } from '@procedureos/contracts';
import type { AiOutputIssue, Sha256 } from '@procedureos/contracts';
import { parsePdl } from '@procedureos/pdl';
import type { z } from 'zod';

/*
 * Reading a model's reply (S07 design §5.6). Hosts without structured outputs may wrap the JSON in
 * prose or code fences: the object from the first `{` to the last `}` is parsed (strict JSON, no
 * prototype keys) and checked against the pass schema. Issues carry paths and codes only.
 */

export type ReplyOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: AiOutputIssue[]; readonly outputHash: Sha256 };

const MAX_ISSUES = 20;

function issuePath(path: readonly PropertyKey[]): string {
  return `/${path.map((p) => String(p).replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
}

export function readModelReply<T>(content: string, schema: z.ZodType<T>): ReplyOutcome<T> {
  const outputHash = sha256Of(content);
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { ok: false, issues: [{ path: '/', code: 'NOT_JSON' }], outputHash };
  }
  const parsed = parsePdl(content.slice(start, end + 1), { format: 'json' });
  if (!parsed.ok) return { ok: false, issues: [{ path: '/', code: 'NOT_JSON' }], outputHash };
  // parsePdl returns null-prototype objects; a plain copy keeps zod's object checks simple.
  const value: unknown = structuredClone(parsed.value);
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    issues: result.error.issues
      .slice(0, MAX_ISSUES)
      .map((issue) => ({ path: issuePath(issue.path), code: issue.code.toUpperCase() })),
    outputHash,
  };
}

/** The repair turn's note: which paths broke which rule, never the values. */
export function repairNote(issues: readonly AiOutputIssue[]): string {
  return [
    'Your previous answer did not match the schema. Problems (JSON pointer: rule):',
    ...issues.slice(0, MAX_ISSUES).map((i) => `- ${i.path}: ${i.code}`),
    'Answer again with the complete JSON object only.',
  ].join('\n');
}
