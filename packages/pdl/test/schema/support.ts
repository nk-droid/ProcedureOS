import type { ZodType } from 'zod';
import { formatPointer } from '../../src/common/pointer.js';
import { parsePdl } from '../../src/parse/parse-pdl.js';
import { issueCode, issuePaths } from '../../src/schema/refine.js';

/** `CODE /pointer` for every issue, sorted, so tests read like the diagnostics T06-009 emits. */
export function issues(schema: ZodType, value: unknown): string[] {
  const result = schema.safeParse(value);
  if (result.success) return [];
  return result.error.issues
    .flatMap((issue) =>
      issuePaths(issue).map((path) => {
        const tokens = path.filter((s): s is string | number => typeof s !== 'symbol');
        return `${issueCode(issue, value)} ${formatPointer(tokens)}`;
      }),
    )
    .sort();
}

/** Parses YAML text the way the compiler does (null-prototype objects). */
export function yaml(text: string): unknown {
  const result = parsePdl(text, { format: 'yaml' });
  if (!result.ok) throw new Error(`fixture does not parse: ${JSON.stringify(result.diagnostics)}`);
  return result.value;
}

/** A minimal procedure that passes `FULL` mode. */
export function fullDocument(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: '1.1',
    key: 'quality.release',
    releaseVersion: '1.0.0',
    name: 'Release a batch',
    description: 'Checks and releases a batch.',
    domain: 'manufacturing',
    steps: [{ id: 'start' }, { id: 'done' }],
    transitions: [{ id: 'e1', from: 'start', to: 'done' }],
    completion: { when: 'done' },
    ...extra,
  };
}
