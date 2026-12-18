import type { Principal, SamplePersonaView } from '@procedureos/contracts';
import { SAMPLE_PERSONA_KEYS } from '@procedureos/contracts';

/**
 * The sample personas (judge path A2): fixed synthetic principals, one per COMPACT_3 user of the
 * S19 role profiles (`fixtures/manufacturing/mappings/role-profiles.yaml`). Their account IDs carry
 * the `sample:` prefix, which no Atlassian account ID has, and exist only in sample tenants. Names
 * are fictional.
 */
export type SamplePersona = SamplePersonaView & {
  /** The COMPACT_3 user the persona stands for. */
  readonly seedUser: 'U1' | 'U2' | 'U3';
  readonly accountId: string;
};

export const SAMPLE_ACCOUNT_PREFIX = 'sample:';

/** The internal administrator that sets a sample tenant up; never selectable by a person. */
export const SAMPLE_ADMIN_ACCOUNT = `${SAMPLE_ACCOUNT_PREFIX}admin`;
export const SAMPLE_ADMIN_NAME = 'Sample administrator';

export const SAMPLE_PERSONAS: readonly SamplePersona[] = [
  {
    key: 'requester-author',
    seedUser: 'U1',
    accountId: `${SAMPLE_ACCOUNT_PREFIX}requester-author`,
    displayName: 'Priya Raman (sample)',
    roles: ['Procurement Requester', 'Procedure Author'],
  },
  {
    key: 'quality-reviewer',
    seedUser: 'U2',
    accountId: `${SAMPLE_ACCOUNT_PREFIX}quality-reviewer`,
    displayName: 'Tomas Lindqvist (sample)',
    roles: ['Supplier Quality Reviewer', 'Finance Approver', 'Procedure Reviewer'],
  },
  {
    key: 'control-owner',
    seedUser: 'U3',
    accountId: `${SAMPLE_ACCOUNT_PREFIX}control-owner`,
    displayName: 'Amara Okafor (sample)',
    roles: ['Compliance Reviewer', 'Qualification Control Owner', 'Publisher'],
  },
];

if (SAMPLE_PERSONAS.map((p) => p.key).join() !== SAMPLE_PERSONA_KEYS.join()) {
  throw new Error('SAMPLE_PERSONAS must list SAMPLE_PERSONA_KEYS in order');
}

const BY_KEY = new Map(SAMPLE_PERSONAS.map((p) => [p.key as string, p] as const));

/** The persona behind a key, or `undefined`. */
export function samplePersona(key: string): SamplePersona | undefined {
  return BY_KEY.get(key);
}

/** The persona's principal, as the context builder sets it. */
export function personaPrincipal(key: string): Principal | undefined {
  const persona = BY_KEY.get(key);
  return persona === undefined ? undefined : { type: 'USER', accountId: persona.accountId };
}

export function personaOfSeedUser(user: 'U1' | 'U2' | 'U3'): SamplePersona {
  const persona = SAMPLE_PERSONAS.find((p) => p.seedUser === user);
  if (persona === undefined) throw new Error(`no sample persona for ${user}`);
  return persona;
}

/** The accounts the fixture directory knows, with their display names. */
export const SAMPLE_DIRECTORY: ReadonlyMap<string, string> = new Map([
  [SAMPLE_ADMIN_ACCOUNT, SAMPLE_ADMIN_NAME],
  ...SAMPLE_PERSONAS.map((p) => [p.accountId, p.displayName] as const),
]);

/** The persona views for the switcher (no account IDs). */
export function personaViews(): SamplePersonaView[] {
  return SAMPLE_PERSONAS.map(({ key, displayName, roles }) => ({
    key,
    displayName,
    roles: [...roles],
  }));
}
