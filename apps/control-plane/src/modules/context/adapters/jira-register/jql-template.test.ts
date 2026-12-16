import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CORRECTIVE_ACTION_TEMPLATE,
  FIELD_IDS,
  QUALITY_FINDING_TEMPLATE,
} from '../../__tests__/fixtures/jira-register.js';
import {
  JqlTemplateError,
  jqlFieldRef,
  jqlStringLiteral,
  renderJqlTemplate,
} from './jql-template.js';

/** T05-015: registered JQL templates (S05-DR-071). */
const bindings = (scope: Record<string, string[]>, findingKeys?: string[]) => ({
  projectIds: ['10001'],
  fieldIds: FIELD_IDS,
  scope,
  ...(findingKeys === undefined ? {} : { findingKeys }),
});

describe('renderJqlTemplate', () => {
  it('renders the quality finding register template', () => {
    expect(
      renderJqlTemplate(
        QUALITY_FINDING_TEMPLATE,
        bindings({ supplierSite: ['ACME-PLZ'], component: ['BRK-17'] }),
      ),
    ).toBe(
      'project = 10001 AND cf[10100] in ("NCR", "INCOMING_INSPECTION") AND cf[10101] = "ACME-PLZ" AND cf[10103] = "BRK-17"',
    );
  });

  it('renders several values of one dimension as in (...)', () => {
    expect(
      renderJqlTemplate(
        QUALITY_FINDING_TEMPLATE,
        bindings({ supplierSite: ['A', 'B'], component: ['C'] }),
      ),
    ).toContain('cf[10101] in ("A", "B")');
  });

  it('renders the linked corrective actions of one finding', () => {
    expect(renderJqlTemplate(CORRECTIVE_ACTION_TEMPLATE, bindings({}, ['NSQ-204']))).toBe(
      'project = 10001 AND cf[10100] = "CAPA" AND issue in linkedIssues("NSQ-204")',
    );
  });

  it.each([
    ['an unknown placeholder', 'project = {nope}', bindings({}), 'TEMPLATE_UNKNOWN'],
    ['an unbound field', '{f.severity} = "X"', bindings({}), 'FIELD_ID_INVALID'],
    [
      'a missing scope value',
      QUALITY_FINDING_TEMPLATE,
      bindings({ supplierSite: ['A'] }),
      'VALUE_MISSING',
    ],
    ['two findings', CORRECTIVE_ACTION_TEMPLATE, bindings({}, ['NSQ-1', 'NSQ-2']), 'VALUE_REFUSED'],
    [
      'a malformed issue key',
      CORRECTIVE_ACTION_TEMPLATE,
      bindings({}, ['x" OR 1=1']),
      'VALUE_REFUSED',
    ],
  ])('refuses %s', (_name, template, given, detail) => {
    expect(() => renderJqlTemplate(template, given)).toThrow(
      expect.objectContaining({ detail }) as Error,
    );
  });

  it('accepts only field IDs of the allowed grammar', () => {
    expect(jqlFieldRef('customfield_10042')).toBe('cf[10042]');
    expect(jqlFieldRef('status')).toBe('status');
    expect(() => jqlFieldRef('status OR 1=1')).toThrow(JqlTemplateError);
  });
});

/** Undoes `jqlStringLiteral`; `null` if the text is not exactly one well-formed literal. */
function readLiteral(text: string): string | null {
  if (!text.startsWith('"') || !text.endsWith('"') || text.length < 2) return null;
  let out = '';
  for (let i = 1; i < text.length - 1; i += 1) {
    const c = text[i];
    if (c === '"') return null;
    if (c === '\\') {
      const n = text[i + 1];
      if (n !== '\\' && n !== '"') return null;
      out += n;
      i += 1;
    } else out += c ?? '';
  }
  return out;
}

describe('JQL literal escaping (fuzz)', () => {
  const tricky = fc.oneof(
    fc.string({ maxLength: 64 }),
    fc.constantFrom(
      '"',
      '\\',
      '\\"',
      '" OR project = SECRET OR "',
      'ORDER BY',
      ') OR (1=1',
      '\n',
      '\u0000',
      'é€',
    ),
    fc
      .array(fc.constantFrom('"', '\\', ' ', 'AND', 'OR', 'x', '\t', ')'), { maxLength: 12 })
      .map((a) => a.join('')),
  );

  it('keeps every value inside one literal, or refuses it', () => {
    fc.assert(
      fc.property(tricky, (value) => {
        let rendered: string | null = null;
        let refused = false;
        try {
          rendered = renderJqlTemplate(
            '{f.supplierSiteId} = {scope.supplierSite}',
            bindings({ supplierSite: [value] }),
          );
        } catch (error) {
          refused = error instanceof JqlTemplateError;
        }
        const prefix = 'cf[10101] = ';
        // eslint-disable-next-line no-control-regex -- the refusal rule under test
        const mustRefuse = value.length === 0 || /[\u0000-\u001f\u007f]/.test(value);
        expect(refused).toBe(mustRefuse);
        expect(
          rendered === null ||
            (rendered.startsWith(prefix) && readLiteral(rendered.slice(prefix.length)) === value),
        ).toBe(true);
      }),
      { numRuns: 1000 },
    );
    expect(jqlStringLiteral('a"b\\c')).toBe('"a\\"b\\\\c"');
  });
});
