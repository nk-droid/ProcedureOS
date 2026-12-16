import { parse } from 'yaml';
import { CreateRoleMappingPayload, AddRoleMappingMemberPayload } from '@procedureos/contracts';
import {
  ROLE_PROFILES_PATH,
  RoleProfilesFile,
  SUBJECT_MAPPINGS_PATH,
  SubjectMappingsFile,
} from '../mappings/model.js';
import type { ContentFiles } from '../validate/cross-refs.js';

/**
 * ProcedureOS-side seeding for the demo (T19-029, thin; PRG-DEC-02). The plan is pure data: an
 * ordered list of command requests built from the fixtures. It makes no call by itself and never
 * touches Atlassian. It only contains setup commands: it never publishes, starts a run or
 * approves anything (S19-DR-064), so a seeded tenant has zero procedure versions and zero runs.
 *
 * Commands that exist on main run through the injected invoker. Steps whose command is still
 * being built carry a `guard` and are reported as BLOCKED until the command is registered.
 */

export const PROFILES = ['COMPACT_3', 'FULL_8'] as const;
export type ProfileName = (typeof PROFILES)[number];

/** The only commands the seed may issue. Anything that decides, publishes or starts is absent. */
export const SEED_COMMANDS = [
  'createRoleMapping',
  'addRoleMappingMember',
  'proposeSubjectMapping',
  'reviewSubjectMapping',
  'enableIndustryPackage',
] as const;
export type SeedCommand = (typeof SEED_COMMANDS)[number];

/**
 * Commands the spec defines that are not on main yet. Remove an entry when its command lands and
 * check the payload shape of its step builder against the real contract.
 */
export const SPEC_ONLY_COMMANDS: Readonly<Record<string, string>> = {
  proposeSubjectMapping: 'T05-009 (S05 mapping commands)',
  reviewSubjectMapping: 'T05-009 (S05 mapping commands)',
  enableIndustryPackage: 'T19-010 (package enablement)',
};

export type SeedStep = {
  id: string;
  command: SeedCommand;
  payload: Record<string, unknown>;
  /** Deterministic, so that running the plan twice is a no-op. */
  idempotencyKey: string;
  /** Set when the command is not on main yet. */
  guard: { task: string } | null;
};

export type PlanOptions = {
  profile: ProfileName;
  /** Persona user (`U1`…) or group (`G-…`) to an Atlassian account or group ID of the demo site. */
  accounts: Readonly<Record<string, string>>;
};

export type Plan = { steps: SeedStep[]; unbound: string[] };

/** Role mappings the reference procedure binds (`role-mapping:<key>`), by persona. */
const MAPPING_DEFS: Record<
  string,
  { name: string; purpose: CreateRoleMappingPayload['purpose']; description: string }
> = {
  procurement: {
    name: 'Procurement requesters',
    purpose: 'TASK',
    description: 'Start qualification requests and collect evidence (SYNTHETIC — Northstar demo).',
  },
  'supplier-quality': {
    name: 'Supplier quality reviewers',
    purpose: 'APPROVAL',
    description: 'Independent quality review of containment (SYNTHETIC — Northstar demo).',
  },
  compliance: {
    name: 'Compliance reviewers',
    purpose: 'APPROVAL',
    description: 'Compliance review of the supplier (SYNTHETIC — Northstar demo).',
  },
  'finance-approvers': {
    name: 'Finance approvers',
    purpose: 'APPROVAL',
    description: 'Finance approval before qualification (SYNTHETIC — Northstar demo).',
  },
  'qualification-control-owner': {
    name: 'Qualification control owners',
    purpose: 'BOTH',
    description:
      'Own the scope, restricted dispositions and follow-ups (SYNTHETIC — Northstar demo).',
  },
};

const key = (...parts: string[]): string =>
  `seed:northstar:${parts.join(':')}`.replaceAll('/', '.');

function guardFor(command: SeedCommand): SeedStep['guard'] {
  const task = SPEC_ONLY_COMMANDS[command];
  return task === undefined ? null : { task };
}

function load<T>(files: ContentFiles, path: string, schema: { parse(v: unknown): T }): T {
  const text = files.get(path);
  if (text === undefined) throw new Error(`${path} is missing`);
  return schema.parse(parse(text));
}

export function buildPlan(files: ContentFiles, options: PlanOptions): Plan {
  const profiles = load(files, ROLE_PROFILES_PATH, RoleProfilesFile);
  const subjects = load(files, SUBJECT_MAPPINGS_PATH, SubjectMappingsFile);
  const profile = profiles.profiles[options.profile];
  const steps: SeedStep[] = [];
  const unbound: string[] = [];
  const add = (
    id: string,
    command: SeedCommand,
    payload: Record<string, unknown>,
    idempotencyKey: string,
  ): void => {
    steps.push({ id, command, payload, idempotencyKey, guard: guardFor(command) });
  };

  for (const version of ['1.0.0', '1.1.0']) {
    add(
      `package-${version}`,
      'enableIndustryPackage',
      { packageKey: 'procedureos.manufacturing.supplier-quality', version },
      key('package', version),
    );
  }

  const personaOf = new Map(
    Object.entries(profiles.personas).flatMap(([persona, def]) =>
      def.roleMapping === null ? [] : [[def.roleMapping, persona] as const],
    ),
  );
  for (const [mappingKey, def] of Object.entries(MAPPING_DEFS)) {
    const payload: CreateRoleMappingPayload = CreateRoleMappingPayload.parse({
      key: mappingKey,
      ...def,
    });
    add(`mapping-${mappingKey}`, 'createRoleMapping', payload, key('role-mapping', mappingKey));
  }
  for (const [mappingKey, persona] of personaOf) {
    const assignment = profile.assignments[persona];
    if (assignment === undefined) continue;
    const external = 'user' in assignment ? assignment.user : assignment.group;
    const id = options.accounts[external];
    if (id === undefined) {
      unbound.push(external);
      continue;
    }
    const payload: AddRoleMappingMemberPayload = AddRoleMappingMemberPayload.parse({
      mappingKey,
      principal: { type: 'user' in assignment ? 'USER' : 'GROUP', id },
    });
    add(
      `member-${mappingKey}-${external}`,
      'addRoleMappingMember',
      payload,
      key('member', mappingKey, external),
    );
  }

  for (const m of subjects.mappings) {
    const base = key('subject-mapping', m.canonicalKind, m.canonicalId, m.externalFieldKey);
    // Provisional payload shape: the S05 contract (T05-009) is not on main yet.
    const proposal = {
      externalSystem: subjects.defaults.externalSystem,
      externalRefType: subjects.defaults.externalRefType,
      externalFieldKey: m.externalFieldKey,
      externalValue: m.externalValue,
      canonicalKind: m.canonicalKind,
      canonicalId: m.canonicalId,
      mappingMethod: m.mappingMethod,
      validFrom: subjects.defaults.validFrom,
    };
    add(
      `subject-${m.canonicalId}-${m.externalValue}`,
      'proposeSubjectMapping',
      proposal,
      `${base}:propose`,
    );
    if (m.mappingMethod === 'REVIEWED_MAPPING') {
      add(
        `subject-review-${m.canonicalId}`,
        'reviewSubjectMapping',
        { proposalRef: `${base}:propose`, reviewNote: m.reviewNote ?? '' },
        `${base}:review`,
      );
    }
  }
  return { steps, unbound: [...new Set(unbound)] };
}

export type StepStatus = 'DONE' | 'BLOCKED' | 'FAILED';
export type StepResult = { id: string; status: StepStatus; detail?: string };

/** Sends one command; the CLI wires it to the control plane, tests pass a fake. */
export type CommandInvoker = {
  /** Whether the command is registered on the target control plane. */
  supports(command: string): boolean;
  invoke(step: SeedStep): Promise<{ ok: boolean; detail?: string }>;
};

/**
 * Runs the steps in order. A step whose command is guarded and unsupported is BLOCKED, not an
 * error; a failed step stops the run (later steps depend on earlier ones).
 */
export async function runPlan(plan: Plan, invoker: CommandInvoker): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for (const step of plan.steps) {
    if (!invoker.supports(step.command)) {
      results.push({
        id: step.id,
        status: 'BLOCKED',
        detail: step.guard === null ? 'command not registered' : `waiting for ${step.guard.task}`,
      });
      continue;
    }
    const outcome = await invoker.invoke(step);
    results.push({
      id: step.id,
      status: outcome.ok ? 'DONE' : 'FAILED',
      ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
    });
    if (!outcome.ok) break;
  }
  return results;
}
