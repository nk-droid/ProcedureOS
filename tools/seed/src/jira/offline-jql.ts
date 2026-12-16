import type { Scope } from '../validate/identifiers.js';
import type { JiraLink, JiraRecordFile } from './model.js';

/**
 * Evaluates a registered JQL template offline over the fixture records, so the demo expectations
 * (which records each register query returns) are checked without a Jira site. Supports exactly
 * the conjunct forms the profile uses and throws on anything else.
 */
export function evaluateTemplate(
  template: string,
  records: readonly JiraRecordFile[],
  links: readonly JiraLink[],
  bind: { scope?: Scope; findingKey?: string },
): string[] {
  const tests = template.split(/\s+AND\s+/).map((conjunct): ((r: JiraRecordFile) => boolean) => {
    let m: RegExpExecArray | null;
    if (/^project = \{projectKey\}$/.test(conjunct)) return () => true;
    if ((m = /^\{f\.(\w+)\} in \(((?:"[^"]*"(?:, )?)+)\)$/.exec(conjunct)) !== null) {
      const field = m[1] ?? '';
      const values = [...(m[2] ?? '').matchAll(/"([^"]*)"/g)].map((v) => v[1]);
      return (r) => values.includes(String(r.fields[field]));
    }
    if ((m = /^\{f\.(\w+)\} = "([^"]*)"$/.exec(conjunct)) !== null) {
      const [, field = '', value] = m;
      return (r) => String(r.fields[field]) === value;
    }
    if ((m = /^\{f\.(\w+)\} = \{scope\.(\w+)\}$/.exec(conjunct)) !== null) {
      const [, field = '', dim = ''] = m;
      const value = bind.scope?.[dim as keyof Scope];
      if (value === undefined) throw new Error(`scope.${dim} is not bound`);
      return (r) => r.fields[field] === value;
    }
    if (/^issue in linkedIssues\(\{findingKey\}\)$/.test(conjunct)) {
      const key = bind.findingKey;
      if (key === undefined) throw new Error('findingKey is not bound');
      const linked = new Set(
        links.flatMap((l) => (l.from === key ? [l.to] : l.to === key ? [l.from] : [])),
      );
      return (r) => linked.has(r.fixtureKey);
    }
    throw new Error(`offline evaluator does not support: ${conjunct}`);
  });
  return records.filter((r) => tests.every((t) => t(r))).map((r) => r.fixtureKey);
}
