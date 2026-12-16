import { parse } from 'yaml';
import type { ReviewSubjectMappingPayload } from '@procedureos/contracts';
import {
  AddRoleMappingMemberPayload,
  AssignRolePayload,
  CreateRoleMappingPayload,
  ProposeSubjectMappingPayload,
} from '@procedureos/contracts';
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
 * Every step names the `actor` (an Atlassian account ID) that sends it, so the invoker runs it
 * through the real command pipeline as that person: the tenant administrator for roles and role
 * mappings, the procedure author for a subject-mapping proposal and the control owner for its
 * review (the reviewer must not be the proposer). Stable-ID mappings have no step: a stable-ID
 * value is its own canonical ID (S05-DR-052), so no mapping row is needed. There is no
 * `enableIndustryPackage` step: nothing in the control plane checks package installation (T19-010
 * does not exist), so enabling a package would change nothing.
 */

export const PROFILES = ['COMPACT_3', 'FULL_8'] as const;
export type ProfileName = (typeof PROFILES)[number];

/** The only commands the seed may issue. Anything that decides, publishes or starts is absent. */
export const SEED_COMMANDS = [
  'createRoleMapping',
  'addRoleMappingMember',
  'proposeSubjectMapping',
  'reviewSubjectMapping',
  'assignRole',
] as const;
export type SeedCommand = (typeof SEED_COMMANDS)[number];

/**
 * Commands the spec defines that are not on main yet, by task. Empty: every seed command exists.
 * Add an entry (and a step `guard`) when a step needs a command that is still being built.
 */
export const SPEC_ONLY_COMMANDS: Readonly<Record<string, string>> = {};

/** The key of the tenant administrator in the accounts file; it sends the role steps. */
export const ADMIN_KEY = 'admin';

/**
 * Platform roles the demo personas need, so no administration screen is required. The execution
 * roles are what lets the personas act on a run: PARTICIPANT performs steps and submits evidence
 * (the requester), APPROVER assesses evidence, approves and records the qualification decision
 * (the reviewers, the finance approver and the control owner). The requester gets no APPROVER
 * grant, and separation of duties is still judged per decision (requester self-approval, quality
 * reviewer vs. restricted disposition), so a grant never lets a person approve their own work.
 * The quality reviewer and the finance approver also get AUDITOR (read-only): an APPROVER reads only runs
 * they take part in, and a run's participants are its requester and initiator, so without a
 * tenant-wide read they could not open the run they have to review (`getExecution` is NOT_FOUND).
 */
const PLATFORM_ROLES: Readonly<Record<string, readonly string[]>> = {
  procedureAuthor: ['PROCEDURE_AUTHOR', 'PROCEDURE_OWNER'],
  procedureReviewer: ['PROCEDURE_REVIEWER'],
  publisher: ['PUBLISHER_CONTROL_OWNER'],
  controlOwner: ['PUBLISHER_CONTROL_OWNER', 'APPROVER'],
  procurementRequester: ['PARTICIPANT'],
  supplierQualityReviewer: ['APPROVER', 'AUDITOR'],
  financeApprover: ['APPROVER', 'AUDITOR'],
  complianceReviewer: ['APPROVER'],
};

export type SeedStep = {
  id: string;
  command: SeedCommand;
  payload: Record<string, unknown>;
  /** The Atlassian account ID that sends the command. */
  actor: string;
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
  /** The account of a persona's user assignment, or `undefined` (and recorded unbound). */
  const accountOfPersona = (persona: string): string | undefined => {
    const assignment = profile.assignments[persona];
    if (assignment === undefined) return undefined;
    const external = 'user' in assignment ? assignment.user : assignment.group;
    const id = options.accounts[external];
    if (id === undefined) unbound.push(external);
    return 'user' in assignment ? id : undefined;
  };
  const admin = options.accounts[ADMIN_KEY];
  if (admin === undefined) unbound.push(ADMIN_KEY);
  const add = (
    id: string,
    command: SeedCommand,
    actor: string,
    payload: Record<string, unknown>,
    idempotencyKey: string,
  ): void => {
    steps.push({ id, command, payload, actor, idempotencyKey, guard: guardFor(command) });
  };

  const granted = new Set<string>();
  for (const [persona, roleKeys] of Object.entries(PLATFORM_ROLES)) {
    const account = accountOfPersona(persona);
    if (account === undefined || admin === undefined) continue;
    for (const roleKey of roleKeys) {
      if (granted.has(`${roleKey}:${account}`)) continue;
      granted.add(`${roleKey}:${account}`);
      const payload: AssignRolePayload = AssignRolePayload.parse({
        roleKey,
        principal: { type: 'USER', id: account },
      });
      add(
        `role-${roleKey}-${account}`,
        'assignRole',
        admin,
        payload,
        key('role', roleKey, account),
      );
    }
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
    if (admin === undefined) continue;
    add(
      `mapping-${mappingKey}`,
      'createRoleMapping',
      admin,
      payload,
      key('role-mapping', mappingKey),
    );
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
    if (admin === undefined) continue;
    add(
      `member-${mappingKey}-${external}`,
      'addRoleMappingMember',
      admin,
      payload,
      key('member', mappingKey, external),
    );
  }

  for (const m of subjects.mappings) {
    // Stable-ID values are their own canonical ID: nothing to propose or review.
    if (m.mappingMethod !== 'REVIEWED_MAPPING') continue;
    const base = key('subject-mapping', m.canonicalKind, m.canonicalId, m.externalFieldKey);
    const proposer = accountOfPersona('procedureAuthor');
    const reviewer = accountOfPersona(m.reviewedBy ?? 'controlOwner');
    if (proposer === undefined || reviewer === undefined) continue;
    const proposal: ProposeSubjectMappingPayload = ProposeSubjectMappingPayload.parse({
      canonicalKind: m.canonicalKind,
      canonicalId: m.canonicalId,
      externalSystem: subjects.defaults.externalSystem,
      externalRefType: subjects.defaults.externalRefType,
      externalFieldKey: m.externalFieldKey,
      externalValue: m.externalValue,
      mappingMethod: m.mappingMethod,
      rationale: m.reviewNote ?? 'Proposed from the Northstar demo fixtures (SYNTHETIC).',
      validFrom: new Date(subjects.defaults.validFrom).toISOString(),
    });
    add(
      `subject-${m.canonicalId}-${m.externalValue}`,
      'proposeSubjectMapping',
      proposer,
      proposal,
      `${base}:propose`,
    );
    // `proposalRef` is the proposal step's idempotency key; the invoker swaps in its mapping ID.
    const review: Omit<ReviewSubjectMappingPayload, 'mappingId'> = {
      decision: 'APPROVE',
      rationale: m.reviewNote ?? 'Reviewed against the Northstar demo fixtures (SYNTHETIC).',
    };
    add(
      `subject-review-${m.canonicalId}`,
      'reviewSubjectMapping',
      reviewer,
      { proposalRef: `${base}:propose`, ...review },
      `${base}:review`,
    );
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
