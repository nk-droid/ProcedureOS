import { JIRA_FIELD_ID_PATTERN } from '@procedureos/contracts';

/**
 * Registered JQL templates (S05-DR-071; the grammar of `register-mapping:jira-quality-register`):
 *
 * - `{projectKey}`: the bound project IDs;
 * - `{f.<logicalKey>}`: a field reference, `cf[<n>]` for `customfield_<n>`, else the system ID;
 * - `{scope.<dimension>}`: the dimension's external values, as escaped JQL string literals;
 * - `{findingKey}`: one finding's issue key, as a string literal.
 *
 * `= {x}` with several values renders as `in (...)`. Values with control characters are refused,
 * never passed through. The adapter appends `ORDER BY id ASC`. A template is data registered with
 * the profile; nothing renders JQL from caller input.
 */

export type TemplateBindings = {
  readonly projectIds: readonly string[];
  /** Logical key → physical field ID. */
  readonly fieldIds: Readonly<Record<string, string>>;
  readonly scope: Readonly<Record<string, readonly string[]>>;
  readonly findingKeys?: readonly string[];
};

export class JqlTemplateError extends Error {
  readonly detail: 'TEMPLATE_UNKNOWN' | 'FIELD_ID_INVALID' | 'VALUE_REFUSED' | 'VALUE_MISSING';

  constructor(detail: JqlTemplateError['detail'], message: string) {
    super(message);
    this.name = 'JqlTemplateError';
    this.detail = detail;
  }
}

const PLACEHOLDER = /(=\s*)?\{([a-zA-Z]+)(?:\.([a-zA-Z][a-zA-Z0-9]{0,63}))?\}/g;
const PROJECT_ID = /^[0-9]{1,20}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,63}-[0-9]{1,20}$/;
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A JQL string literal: backslash and double quote escaped; control characters refused. */
export function jqlStringLiteral(value: string): string {
  if (CONTROL.test(value))
    throw new JqlTemplateError('VALUE_REFUSED', 'control character in value');
  if (value.length === 0 || value.length > 512) {
    throw new JqlTemplateError('VALUE_REFUSED', 'empty or overlong value');
  }
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/** `cf[<n>]` for a custom field, else the system field ID; anything else is refused. */
export function jqlFieldRef(fieldId: string): string {
  if (!JIRA_FIELD_ID_PATTERN.test(fieldId)) {
    throw new JqlTemplateError('FIELD_ID_INVALID', 'field ID outside the allowed grammar');
  }
  const custom = /^customfield_([0-9]{1,10})$/.exec(fieldId);
  return custom === null ? fieldId : `cf[${custom[1] ?? ''}]`;
}

function list(operator: string | undefined, literals: readonly string[]): string {
  if (literals.length === 0) throw new JqlTemplateError('VALUE_MISSING', 'no value to bind');
  if (operator === undefined) {
    if (literals.length > 1) throw new JqlTemplateError('VALUE_REFUSED', 'several values');
    return literals[0] ?? '';
  }
  return literals.length === 1 ? `${operator}${literals[0] ?? ''}` : `in (${literals.join(', ')})`;
}

export function renderJqlTemplate(template: string, bindings: TemplateBindings): string {
  return template.replace(
    PLACEHOLDER,
    (_match, operator: string | undefined, name: string, key: string | undefined) => {
      switch (name) {
        case 'projectKey': {
          if (key !== undefined) break;
          for (const id of bindings.projectIds) {
            if (!PROJECT_ID.test(id)) throw new JqlTemplateError('VALUE_REFUSED', 'project ID');
          }
          return list(operator, bindings.projectIds);
        }
        case 'f': {
          if (key === undefined) break;
          const fieldId = Object.hasOwn(bindings.fieldIds, key)
            ? bindings.fieldIds[key]
            : undefined;
          if (fieldId === undefined)
            throw new JqlTemplateError('FIELD_ID_INVALID', `no field for ${key}`);
          return `${operator ?? ''}${jqlFieldRef(fieldId)}`;
        }
        case 'scope': {
          if (key === undefined) break;
          const values = Object.hasOwn(bindings.scope, key) ? (bindings.scope[key] ?? []) : [];
          return list(operator, values.map(jqlStringLiteral));
        }
        case 'findingKey': {
          if (key !== undefined) break;
          const keys = bindings.findingKeys ?? [];
          for (const k of keys) {
            if (!ISSUE_KEY.test(k)) throw new JqlTemplateError('VALUE_REFUSED', 'issue key');
          }
          return list(operator, keys.map(jqlStringLiteral));
        }
      }
      throw new JqlTemplateError('TEMPLATE_UNKNOWN', `unknown placeholder ${name}`);
    },
  );
}
