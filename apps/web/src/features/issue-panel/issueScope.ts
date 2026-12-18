import { useQuery } from '@tanstack/react-query';
import { loadForgeBridge } from '../../app/bridge/forge.js';
import { SCOPE_DIMENSIONS } from './scope.js';
import type { ScopeValues } from './scope.js';

/** A field's display name reduced to what is compared: no "POS " prefix, no " ID" suffix, no case. */
function normalizeName(name: string): string {
  return name
    .trim()
    .replace(/^pos\s+/i, '')
    .replace(/\s+id$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** A dimension name (`supplierSiteId`) reduced the same way (`suppliersite`). */
function normalizeDimension(name: string): string {
  return name.toLowerCase().replace(/id$/, '');
}

/**
 * The text of a Jira field value: a string, a number, an option/user-like object, or a labels
 * field's list (its first entry).
 */
function textOf(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const entry of value as unknown[]) {
      const text = textOf(entry);
      if (text !== undefined) return text;
    }
    return undefined;
  }
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object' && value !== null) {
    for (const key of ['value', 'name', 'key']) {
      const inner = (value as Record<string, unknown>)[key];
      if (typeof inner === 'string' && inner.trim() !== '') return inner.trim();
    }
  }
  return undefined;
}

/**
 * The scope dimensions found on an issue: custom fields matched by display name to the declared
 * dimensions. Field IDs differ per site, so only names are used.
 */
export function scopeFromIssue(body: unknown): ScopeValues {
  if (typeof body !== 'object' || body === null) return {};
  const { fields, names } = body as { fields?: unknown; names?: unknown };
  if (typeof fields !== 'object' || fields === null) return {};
  if (typeof names !== 'object' || names === null) return {};
  const wanted = new Map(SCOPE_DIMENSIONS.map(({ name }) => [normalizeDimension(name), name]));
  const out: Record<string, string> = {};
  for (const [fieldId, displayName] of Object.entries(names)) {
    if (!fieldId.startsWith('customfield_') || typeof displayName !== 'string') continue;
    const dimension = wanted.get(normalizeName(displayName));
    if (dimension === undefined || dimension in out) continue;
    const value = textOf((fields as Record<string, unknown>)[fieldId]);
    if (value !== undefined) out[dimension] = value;
  }
  return out;
}

async function readIssueScope(issueId: string): Promise<ScopeValues> {
  const { requestJira } = await loadForgeBridge();
  const response = await requestJira(
    `/rest/api/3/issue/${encodeURIComponent(issueId)}?expand=names`,
    { headers: { Accept: 'application/json' } },
  );
  if (!response.ok) return {};
  return scopeFromIssue(await response.json());
}

/** The scope read from the issue; `{}` when Jira cannot be read (the form then asks for it). */
export function useIssueScope(issueId: string): { scope: ScopeValues; loading: boolean } {
  const query = useQuery({
    queryKey: ['issue-scope', issueId],
    queryFn: () => readIssueScope(issueId).catch((): ScopeValues => ({})),
    retry: false,
    staleTime: 60_000,
  });
  return { scope: query.data ?? {}, loading: query.isPending };
}
