import {
  FindingContainment,
  FindingCorrectiveAction,
  FindingDisposition,
  FindingEffectiveness,
} from '@procedureos/contracts';
import { z } from 'zod';

/**
 * Content schema of a register mapping profile (`register-mapping:<key>@<version>`, S19 design
 * §3.4.5). Local to this package until T19-001 adds the package loader; S05 reads the same data
 * through the extension registry.
 */

export const REGISTER_RECORD_TYPES = [
  'QUALIFICATION_REQUEST',
  'NCR',
  'INCOMING_INSPECTION',
  'CAPA',
  'SUPPLIER_PROFILE',
] as const;
export const RegisterRecordType = z.enum(REGISTER_RECORD_TYPES);
export type RegisterRecordType = z.infer<typeof RegisterRecordType>;

export const REGISTER_SCOPE_DIMENSIONS = [
  'supplier',
  'supplierSite',
  'receivingPlant',
  'component',
  'revision',
] as const;
export type RegisterScopeDimension = (typeof REGISTER_SCOPE_DIMENSIONS)[number];

/** Field IDs the S05 adapter accepts (S05-DR-071). */
export const JIRA_FIELD_ID = /^(customfield_\d{1,10}|[a-z][a-zA-Z]{1,40})$/;

const LogicalKey = z.string().regex(/^[a-z][a-zA-Z0-9]{1,40}$/);
const VersionedRef = (kind: string) =>
  z.string().regex(new RegExp(`^${kind}:[a-z][a-z0-9.-]*@\\d+\\.\\d+\\.\\d+$`));

export const RegisterField = z.strictObject({
  label: z.string().min(1).max(64),
  adminFieldType: z.enum(['LABELS', 'TEXT', 'PARAGRAPH', 'NUMBER']),
  valueType: z.enum(['ENUM', 'CANONICAL_ID', 'ID_LIST', 'BOOLEAN', 'TEXT', 'ISSUE_KEY', 'INTEGER']),
  values: z.array(z.string().min(1)).min(1).optional(),
  target: z.enum([
    'routing',
    'scope',
    'candidateMapping',
    'findingReference',
    'fact',
    'input',
    'requalification',
    'capaRecord',
  ]),
  scopeDimension: z.enum(REGISTER_SCOPE_DIMENSIONS).optional(),
  required: z.boolean(),
  recordTypes: z.array(RegisterRecordType).min(1),
});
export type RegisterField = z.infer<typeof RegisterField>;

/** Canonical value sets the domain-state fields must carry (QLF-005, S00 §9). */
const DOMAIN_STATE_VALUES: Record<string, readonly string[]> = {
  dispositionState: FindingDisposition.options,
  containmentState: FindingContainment.options,
  correctiveActionState: FindingCorrectiveAction.options,
  effectivenessState: FindingEffectiveness.options,
};

/** S13-DR-015: a Jira status category implies at most these domain values. */
const STATUS_MAY_IMPLY: Record<string, string> = {
  correctiveActionState: 'IMPLEMENTED',
  dispositionState: 'CLOSED',
};

const PLACEHOLDER = /\{([^{}]*)\}/g;

export const RegisterMappingProfile = z
  .strictObject({
    kind: z.literal('register-mapping'),
    key: z.string().regex(/^[a-z][a-z0-9-]*$/),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    adapter: VersionedRef('adapter'),
    domainFieldMappings: VersionedRef('fm'),
    provisioning: z.strictObject({
      mechanisms: z.array(z.enum(['APP_FIELDS', 'ENTITY_PROPERTIES', 'ADMIN_FIELDS'])).min(1),
      r1: z.enum(['APP_FIELDS', 'ENTITY_PROPERTIES', 'ADMIN_FIELDS']),
    }),
    fields: z.record(LogicalKey, RegisterField),
    statusPolicy: z.strictObject({
      usedForFacts: z.literal(false),
      rules: z.array(
        z.strictObject({
          recordTypes: z.array(RegisterRecordType).min(1),
          statusCategory: z.enum(['new', 'indeterminate', 'done']),
          atMost: z.strictObject({ field: LogicalKey, value: z.string() }),
        }),
      ),
    }),
    jqlTemplates: z.record(
      z.enum(['qualityFindingRegister', 'correctiveActionRegister']),
      z.strictObject({
        recordTypes: z.array(RegisterRecordType).min(1),
        template: z.string().min(10).max(1000),
      }),
    ),
  })
  .superRefine((p, ctx) => {
    const fail = (message: string, path: (string | number)[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    for (const [key, field] of Object.entries(p.fields)) {
      const canonical = DOMAIN_STATE_VALUES[key];
      if (canonical !== undefined && (field.values ?? []).join() !== canonical.join())
        fail(`${key} values must be ${canonical.join(', ')}`, ['fields', key, 'values']);
      if (
        (field.valueType === 'ENUM' || field.valueType === 'BOOLEAN') !==
        (field.values !== undefined)
      )
        fail(`${key}: enumerated values go with ENUM and BOOLEAN fields only`, ['fields', key]);
      if ((field.target === 'scope') !== (field.scopeDimension !== undefined))
        fail(`${key}: scope fields need a scopeDimension`, ['fields', key]);
    }
    for (const d of REGISTER_SCOPE_DIMENSIONS) {
      const bound = Object.values(p.fields).filter((f) => f.scopeDimension === d);
      if (bound.length !== 1) fail(`scope dimension ${d} needs exactly one field`, ['fields']);
    }
    p.statusPolicy.rules.forEach((r, i) => {
      if (STATUS_MAY_IMPLY[r.atMost.field] !== r.atMost.value)
        fail(
          `a status category may imply only ${Object.entries(STATUS_MAY_IMPLY)
            .map(([f, v]) => `${f}=${v}`)
            .join(' or ')} (S13-DR-015)`,
          ['statusPolicy', 'rules', i],
        );
    });
    for (const [name, t] of Object.entries(p.jqlTemplates)) {
      for (const [, ph = ''] of t.template.matchAll(PLACEHOLDER)) {
        const [kind, arg] = ph.split('.', 2);
        const ok =
          ph === 'projectKey' ||
          ph === 'findingKey' ||
          (kind === 'f' && arg !== undefined && arg in p.fields) ||
          (kind === 'scope' &&
            (REGISTER_SCOPE_DIMENSIONS as readonly string[]).includes(arg ?? ''));
        if (!ok) fail(`unknown placeholder {${ph}}`, ['jqlTemplates', name, 'template']);
      }
      if (/\border\s+by\b/i.test(t.template))
        fail('the adapter appends ORDER BY; templates must not', [
          'jqlTemplates',
          name,
          'template',
        ]);
    }
  });
export type RegisterMappingProfile = z.infer<typeof RegisterMappingProfile>;

export type JqlBinding = {
  projectKey: string;
  /** Logical field key → physical Jira field ID (from the fixture or tenant manifest). */
  fieldIds: Readonly<Record<string, string>>;
  scope?: Readonly<Partial<Record<RegisterScopeDimension, string>>>;
  findingKey?: string;
};

/** JQL string literal: quotes and backslashes escaped; control characters rejected (S05-DR-071). */
export function jqlStringLiteral(value: string): string {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) throw new Error('control character in JQL value');
  }
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Binds a registered template (grammar in the profile header). Content tooling only: the S05
 * adapter has its own renderer and never imports this package (D-24).
 */
export function bindJqlTemplate(template: string, b: JqlBinding): string {
  return template.replace(PLACEHOLDER, (_m, ph: string) => {
    if (ph === 'projectKey') return jqlStringLiteral(b.projectKey);
    if (ph === 'findingKey') {
      if (b.findingKey === undefined) throw new Error('findingKey is not bound');
      return jqlStringLiteral(b.findingKey);
    }
    const [kind, arg = ''] = ph.split('.', 2);
    if (kind === 'f') {
      const id = b.fieldIds[arg];
      if (id === undefined || !JIRA_FIELD_ID.test(id))
        throw new Error(`no valid field ID for ${arg}`);
      const custom = /^customfield_(\d+)$/.exec(id);
      return custom === null ? id : `cf[${custom[1] ?? ''}]`;
    }
    const value = kind === 'scope' ? b.scope?.[arg as RegisterScopeDimension] : undefined;
    if (value === undefined) throw new Error(`placeholder {${ph}} is not bound`);
    return jqlStringLiteral(value);
  });
}
