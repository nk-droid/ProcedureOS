import type { DraftingPlaceholder, GroundingClass, ProvenanceClass } from '@procedureos/contracts';
import { isIdentifier } from '@procedureos/pdl';
import type {
  EndItem,
  EvidenceItem,
  ObligationItem,
  PolicyItem,
  RoleItem,
  SeparationItem,
  StepItem,
} from '../schemas/passes.js';
import type { Grounded, GroundedRef } from './grounding.js';
import type { ReviewItemInput } from './review-items.js';
import type { DraftingVocabulary } from './vocabulary.js';
import { compareVersions, packageVersionFor } from './vocabulary.js';

/*
 * The assembler (S07 design §5.8, pure and deterministic): grounded items become a PDL v1.1
 * document. The model never writes PDL; anything it could not decide becomes a typed placeholder
 * plus a review item, chosen so the draft compiles at DRAFT purpose while publication fails until
 * a person binds it (an `unmapped-` role mapping, a `false` guard, no evidence contract). Every
 * element made from an item carries an `x-pos-extraction` marker and its clause provenance.
 *
 * A full draft starts from an empty procedure (`start` → success end); a patch starts from the
 * base version's document. Either way each step is inserted after the step it follows: the
 * forward transition of that step is retargeted to the new node, and the new node continues to the
 * old target. A full draft inserts in listed order; a patch inserts after the step each item names.
 */

type Json = Record<string, unknown>;
type PdlNode = Json & { id: string; type: string };
type PdlTransition = Json & { id: string; from: string; to: string };

export type DraftItems = {
  readonly roles: readonly Grounded<RoleItem>[];
  readonly steps: readonly Grounded<StepItem>[];
  readonly ends: readonly Grounded<EndItem>[];
  readonly obligations: readonly Grounded<ObligationItem>[];
  readonly evidence: readonly Grounded<EvidenceItem>[];
  readonly policies: readonly Grounded<PolicyItem>[];
  readonly separations: readonly Grounded<SeparationItem>[];
};

export const EMPTY_ITEMS: DraftItems = {
  roles: [],
  steps: [],
  ends: [],
  obligations: [],
  evidence: [],
  policies: [],
  separations: [],
};

export type AssemblyContext = {
  readonly runId: string;
  readonly source: {
    readonly sourceId: string;
    readonly snapshotId: string;
    readonly version: string;
  };
  /** `releaseVersion` is the full draft's; a patch moves the base's to its next minor. */
  readonly procedure: {
    readonly key: string;
    readonly name: string;
    readonly releaseVersion: string;
  };
  readonly vocabulary: DraftingVocabulary;
  readonly provenanceClass: ProvenanceClass;
  readonly mode: 'AI' | 'SKELETON';
  readonly model: string | null;
  readonly promptHash: string | null;
};

export type Assembled = {
  readonly document: Json;
  readonly reviews: ReviewItemInput[];
  /** Elements placed per item, `itemId` → JSON pointer. */
  readonly placed: ReadonlyMap<string, string>;
};

export const PLACEHOLDER_ROLE = 'unassigned';
/** The guard of a decision branch a person must still write. */
export const BRANCH_PLACEHOLDER = 'false';
/**
 * The `when` of a conditional obligation a person must still write. It differs from the branch
 * placeholder so the compiler does not tie the obligation to a placeholder branch.
 */
export const OBLIGATION_PLACEHOLDER = 'not true';
export const EVIDENCE_EXCEPTION = 'evidenceNotProvided';
const IMPORT_INTEGRITY = 'resolved-and-recorded-at-publication';

const MARKER = 'x-pos-extraction';

function markerOf(
  ctx: AssemblyContext,
  itemId: string,
  grounding: GroundingClass | undefined,
  extra: { placeholder?: DraftingPlaceholder; conditionText?: string } = {},
): Json {
  return {
    provenanceClass: ctx.provenanceClass,
    runId: ctx.runId,
    item: itemId,
    ...(grounding === undefined ? {} : { grounding }),
    status: 'PROPOSED',
    ...(extra.placeholder === undefined ? {} : { placeholder: extra.placeholder }),
    ...(extra.conditionText === undefined
      ? {}
      : { conditionText: extra.conditionText.slice(0, 500) }),
  };
}

function provenanceOf(
  ctx: AssemblyContext,
  refs: readonly GroundedRef[],
  grounding: GroundingClass,
): Json[] {
  return refs.slice(0, 50).map((ref) => ({
    clause: `source-clause:${ref.anchor}`,
    snapshot: ctx.source.snapshotId,
    grounding,
  }));
}

/** A clean `camelCase` PDL ID: the item key when it is one, else a derived one. */
function idFrom(key: string): string {
  const cleaned = key.replace(/[^A-Za-z0-9_]/g, '').replace(/^[^a-z]+/, '');
  const candidate = cleaned.length === 0 ? 'item' : cleaned.slice(0, 48);
  return isIdentifier(candidate) ? candidate : `item${candidate.slice(0, 40)}`;
}

function uniqueId(wanted: string, taken: ReadonlySet<string>): string {
  const base = idFrom(wanted);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base.slice(0, 60)}${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function kebab(id: string): string {
  return id
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase()
    .slice(0, 48);
}

export function bumpMinor(version: unknown): string | undefined {
  if (typeof version !== 'string') return undefined;
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (match === null) return undefined;
  return `${match[1] ?? '0'}.${String(Number(match[2] ?? '0') + 1)}.0`;
}

/** Mutable working state over the document being assembled. */
class Draft {
  readonly doc: Json;
  readonly reviews: ReviewItemInput[] = [];
  readonly contractsUsed = new Set<string>();
  /** Item key → PDL ID, per item kind. */
  readonly roleIds = new Map<string, string>();
  readonly stepIds = new Map<string, string>();
  readonly obligationIds = new Map<string, string>();
  readonly sourceMap: Json[] = [];

  constructor(
    readonly ctx: AssemblyContext,
    doc: Json,
  ) {
    this.doc = doc;
  }

  get nodes(): PdlNode[] {
    if (!Array.isArray(this.doc['steps'])) this.doc['steps'] = [];
    return this.doc['steps'] as PdlNode[];
  }

  get transitions(): PdlTransition[] {
    if (!Array.isArray(this.doc['transitions'])) this.doc['transitions'] = [];
    return this.doc['transitions'] as PdlTransition[];
  }

  record(key: 'roles' | 'obligations' | 'exceptions'): Json {
    const value = this.doc[key];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Json;
    const created: Json = {};
    this.doc[key] = created;
    return created;
  }

  node(id: string): PdlNode | undefined {
    return this.nodes.find((n) => n.id === id);
  }

  nextTransitionId(): string {
    let max = 0;
    let width = 2;
    for (const t of this.transitions) {
      const match = /^t(\d+)$/.exec(t.id);
      if (match?.[1] !== undefined) {
        max = Math.max(max, Number(match[1]));
        width = Math.max(width, match[1].length);
      }
    }
    return `t${String(max + 1).padStart(width, '0')}`;
  }

  addTransition(t: Omit<PdlTransition, 'id'>): PdlTransition {
    const transition = { id: this.nextTransitionId(), ...t } as PdlTransition;
    this.transitions.push(transition);
    return transition;
  }

  review(input: ReviewItemInput): void {
    this.reviews.push(input);
  }

  mapSource(pointer: string, refs: readonly GroundedRef[]): void {
    if (refs.length === 0) return;
    this.sourceMap.push({
      pointer,
      clauses: [...new Set(refs.map((r) => `source-clause:${r.anchor}`))].slice(0, 50),
    });
  }

  /** The end a rejection or failed evidence leads to; created when the document has none. */
  rejectionEnd(): string {
    const ends = this.nodes.filter((n) => n.type === 'end' && n['outcome'] === 'exception');
    const named = ends.find((n) => /reject/i.test(n.id)) ?? ends[0];
    if (named !== undefined) return named.id;
    const id = uniqueId('endRejected', new Set(this.nodes.map((n) => n.id)));
    this.nodes.push({ id, type: 'end', name: 'Rejected', outcome: 'exception' });
    return id;
  }

  evidenceException(): string {
    const exceptions = this.record('exceptions');
    if (exceptions[EVIDENCE_EXCEPTION] === undefined) {
      exceptions[EVIDENCE_EXCEPTION] = {
        classification: 'EXCEPTION',
        severity: 'major',
        handler: this.rejectionEnd(),
        raiseDeviation: true,
        label: 'Required evidence was not provided',
      };
    }
    return EVIDENCE_EXCEPTION;
  }
}

/** The transitions that carry a node forward on its normal path; `null` when that is unclear. */
function forwardTransitions(draft: Draft, nodeId: string): PdlTransition[] | null {
  const node = draft.node(nodeId);
  if (node === undefined || node.type === 'end') return null;
  const out = draft.transitions.filter((t) => t.from === nodeId);
  const on = (token: string) => out.filter((t) => t['on'] === token);
  let forward: PdlTransition[];
  switch (node.type) {
    case 'evidence_collection':
      forward = on('COMPLETED');
      break;
    case 'approval':
      forward = on('APPROVE');
      break;
    case 'human_task':
      forward = on('COMPLETED').length > 0 ? on('COMPLETED') : out.length === 1 ? out : [];
      break;
    default: {
      const defaults = out.filter((t) => t['default'] === true);
      forward = defaults.length === 1 ? defaults : out.length === 1 ? out : [];
    }
  }
  if (forward.length === 0) return null;
  return new Set(forward.map((t) => t.to)).size === 1 ? forward : null;
}

function resolveRole(draft: Draft, roleKey: string | null, itemId: string): string {
  const roles = draft.record('roles');
  const id =
    roleKey === null
      ? undefined
      : (draft.roleIds.get(roleKey) ?? (roles[roleKey] === undefined ? undefined : roleKey));
  if (id !== undefined) return id;
  if (roles[PLACEHOLDER_ROLE] === undefined) {
    roles[PLACEHOLDER_ROLE] = {
      binding: `role-mapping:unmapped-${PLACEHOLDER_ROLE}`,
      label: 'Unassigned (to be chosen)',
      [MARKER]: markerOf(draft.ctx, `role:${PLACEHOLDER_ROLE}`, undefined, {
        placeholder: 'ROLE_MAPPING',
      }),
    };
  }
  draft.review({
    kind: 'MISSING_ROLE',
    severity: 'BLOCKING',
    code: roleKey === null ? 'NO_ROLE' : 'UNKNOWN_ROLE',
    item: itemId,
    detail: `No role performs this step, so it was given the placeholder role "${PLACEHOLDER_ROLE}".`,
  });
  return PLACEHOLDER_ROLE;
}

function addRoles(draft: Draft, items: DraftItems): void {
  const roles = draft.record('roles');
  const mappings = new Map(draft.ctx.vocabulary.roleMappings.map((m) => [m.key, m]));
  const boundMappings = new Map<string, string>();
  for (const [id, decl] of Object.entries(roles)) {
    const binding = (decl as Json)['binding'];
    if (typeof binding === 'string') boundMappings.set(binding, id);
  }
  for (const item of items.roles) {
    const mapping = item.mappingKey === null ? undefined : mappings.get(item.mappingKey);
    const binding = `role-mapping:${mapping?.key ?? `unmapped-${kebab(item.key)}`}`;
    // A role the base already declares (same key or same mapping) is reused, not duplicated.
    const existing = roles[item.key] !== undefined ? item.key : boundMappings.get(binding);
    if (existing !== undefined && mapping !== undefined) {
      draft.roleIds.set(item.key, existing);
      continue;
    }
    const id = uniqueId(item.key, new Set(Object.keys(roles)));
    roles[id] = {
      binding,
      label: item.label,
      [MARKER]: markerOf(
        draft.ctx,
        item.itemId,
        item.grounding,
        mapping === undefined ? { placeholder: 'ROLE_MAPPING' } : {},
      ),
    };
    draft.roleIds.set(item.key, id);
    draft.mapSource(`/roles/${id}`, item.refs);
    if (mapping === undefined) {
      draft.review({
        kind: 'UNBOUND_ROLE',
        severity: 'BLOCKING',
        code: item.mappingKey === null ? 'NO_ROLE_MAPPING' : 'UNKNOWN_ROLE_MAPPING',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail: 'No role mapping of the package fits this role; choose one before publication.',
      });
    }
  }
}

function forwardToken(type: string): string | undefined {
  if (type === 'approval') return 'APPROVE';
  if (type === 'evidence_collection' || type === 'human_task') return 'COMPLETED';
  return undefined;
}

function nodeOf(draft: Draft, item: Grounded<StepItem>, id: string): PdlNode {
  const base: PdlNode = {
    id,
    type: 'human_task',
    name: item.name,
    ...(item.instructions === null ? {} : { instructions: item.instructions }),
    provenance: provenanceOf(draft.ctx, item.refs, item.grounding),
    [MARKER]: markerOf(draft.ctx, item.itemId, item.grounding),
  };
  switch (item.kind) {
    case 'APPROVAL':
      return {
        ...base,
        type: 'approval',
        approverRole: resolveRole(draft, item.roleKey, item.itemId),
        controlled: true,
        requireCommentOn: ['REJECT', 'REQUEST_CHANGES'],
      };
    case 'EVIDENCE_COLLECTION':
      return {
        ...base,
        type: 'evidence_collection',
        assignment: { role: resolveRole(draft, item.roleKey, item.itemId) },
        evidence: [],
      };
    case 'DECISION':
      // A decision has no performer and no instructions: people write its branch guards.
      return {
        id,
        type: 'decision',
        name: item.name,
        evaluate: 'conditions',
        evaluation: 'first_match',
        provenance: base['provenance'],
        [MARKER]: base[MARKER],
      };
    case 'HUMAN_TASK':
      return {
        ...base,
        assignment: { role: resolveRole(draft, item.roleKey, item.itemId) },
        outcomes: ['COMPLETED'],
      };
  }
}

/** Inserts `node` after `afterId`; `false` when `afterId` has no clear forward path. */
function insertAfter(draft: Draft, afterId: string, node: PdlNode): boolean {
  const forward = forwardTransitions(draft, afterId);
  const target = forward?.[0]?.to;
  if (forward === null || target === undefined) return false;
  for (const t of forward) t.to = node.id;
  const at = draft.nodes.findIndex((n) => n.id === afterId);
  draft.nodes.splice(at + 1, 0, node);
  const token = forwardToken(node.type);
  if (node.type === 'decision') {
    draft.addTransition({ from: node.id, to: target, default: true });
  } else {
    draft.addTransition({
      from: node.id,
      to: target,
      ...(token === undefined ? {} : { on: token }),
    });
  }
  if (node.type === 'approval') {
    const rejected = draft.rejectionEnd();
    draft.addTransition({ from: node.id, to: rejected, on: 'REJECT' });
    draft.addTransition({ from: node.id, to: rejected, on: 'REQUEST_CHANGES' });
  }
  return true;
}

function addSteps(draft: Draft, items: DraftItems, placement: 'SEQUENTIAL' | 'AFTER'): void {
  const taken = new Set(draft.nodes.map((n) => n.id));
  // IDs first, so `after` may name a step listed later in the same reply.
  const planned = items.steps.map((item) => {
    const id = uniqueId(item.key, taken);
    taken.add(id);
    draft.stepIds.set(item.key, id);
    return { item, id };
  });
  let previous = draft.nodes.find((n) => n.type === 'start')?.id ?? null;
  const pending = [...planned];
  // Patch placement may depend on another new step: repeat while progress is made.
  for (let progressed = true; progressed && pending.length > 0;) {
    progressed = false;
    for (const entry of [...pending]) {
      const { item, id } = entry;
      let afterId: string | null;
      if (placement === 'SEQUENTIAL') afterId = previous;
      else afterId = item.after === null ? null : (draft.stepIds.get(item.after) ?? item.after);
      if (afterId !== null && draft.node(afterId) === undefined) continue;
      const placed = afterId !== null && insertAfter(draft, afterId, nodeOf(draft, item, id));
      pending.splice(pending.indexOf(entry), 1);
      progressed = true;
      if (placed) {
        previous = id;
        continue;
      }
      draft.stepIds.delete(item.key);
      draft.review({
        kind: 'UNKNOWN_REFERENCE',
        severity: 'BLOCKING',
        code: afterId === null ? 'STEP_NOT_PLACED' : 'STEP_PLACEMENT_UNCLEAR',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail:
          'The step could not be placed after a step with a single forward path; add it by hand.',
      });
    }
  }
  for (const { item } of pending) {
    draft.stepIds.delete(item.key);
    draft.review({
      kind: 'UNKNOWN_REFERENCE',
      severity: 'BLOCKING',
      code: 'STEP_NOT_PLACED',
      clauseIds: item.refs.map((r) => r.clauseId),
      item: item.itemId,
      detail: 'The step names a step to follow that does not exist; add it by hand.',
    });
  }
  // Decision branches once every node exists.
  for (const { item, id } of planned) {
    if (item.kind !== 'DECISION' || draft.node(id) === undefined) continue;
    const fallback = draft.transitions.find((t) => t.from === id && t['default'] === true)?.to;
    item.branches.forEach((branch, n) => {
      const to =
        branch.toStepKey === null ? fallback : (draft.stepIds.get(branch.toStepKey) ?? undefined);
      if (to === undefined) {
        draft.review({
          kind: 'UNKNOWN_REFERENCE',
          severity: 'ADVISORY',
          code: 'BRANCH_TARGET_UNKNOWN',
          clauseIds: item.refs.map((r) => r.clauseId),
          item: item.itemId,
          detail: `Branch "${branch.label}" leads to a step that does not exist; it was left out.`,
        });
        return;
      }
      draft.addTransition({
        from: id,
        to,
        when: BRANCH_PLACEHOLDER,
        [MARKER]: markerOf(draft.ctx, `${item.itemId}#${String(n + 1)}`, item.grounding, {
          placeholder: 'CONDITION',
          conditionText: `${branch.label}: ${branch.conditionText}`,
        }),
      });
      draft.review({
        kind: 'UNBOUND_CONDITION',
        severity: 'BLOCKING',
        code: 'BRANCH_CONDITION',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail: `Write branch "${branch.label}" as an expression; its guard is a placeholder.`,
      });
    });
  }
}

function contractKnown(draft: Draft, ref: string): boolean {
  return draft.ctx.vocabulary.evidenceContracts.some((c) => c.ref === ref);
}

/**
 * The approval by `role` at a node, or the drafted one directly after it; `undefined` when there is
 * none. An approval of the base version is never given new work: a person decides that.
 */
function approvalAt(draft: Draft, nodeId: string, role: string): string | undefined {
  const drafted = new Set(draft.stepIds.values());
  const next = new Set((forwardTransitions(draft, nodeId) ?? []).map((t) => t.to));
  const after = next.size === 1 ? [...next].filter((id) => drafted.has(id)) : [];
  return [nodeId, ...after].find((id) => {
    const node = draft.node(id);
    return node?.type === 'approval' && node['approverRole'] === role;
  });
}

function addObligations(draft: Draft, items: DraftItems): void {
  const obligations = draft.record('obligations');
  const rules = rulesOf(draft.doc);
  for (const item of items.obligations) {
    const nodeId =
      item.stepKey === null ? undefined : (draft.stepIds.get(item.stepKey) ?? item.stepKey);
    if (nodeId === undefined || draft.node(nodeId) === undefined) {
      draft.review({
        kind: 'UNKNOWN_REFERENCE',
        severity: 'BLOCKING',
        code: 'OBLIGATION_STEP_UNKNOWN',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail: 'The obligation names no step of the draft that satisfies it; it was left out.',
      });
      continue;
    }
    if (draft.node(nodeId)?.type === 'decision') {
      draft.review({
        kind: 'UNKNOWN_REFERENCE',
        severity: 'BLOCKING',
        code: 'OBLIGATION_ON_DECISION',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail:
          'A decision only chooses a path, so it cannot meet this obligation; it was left out. Write it as a branch, or name the step that meets it.',
      });
      continue;
    }
    const id = uniqueId(item.key, new Set(Object.keys(obligations)));
    draft.obligationIds.set(item.key, id);
    const approvalRole =
      item.approvalRoleKey === null
        ? undefined
        : (draft.roleIds.get(item.approvalRoleKey) ??
          (draft.record('roles')[item.approvalRoleKey] === undefined
            ? undefined
            : item.approvalRoleKey));
    // Models often name the step that collects the document, not the approval that follows it.
    const approval =
      approvalRole === undefined ? undefined : approvalAt(draft, nodeId, approvalRole);
    const decl: Json = { node: approval ?? nodeId, label: item.label };
    let placeholder: DraftingPlaceholder | undefined;
    const rule = item.ruleId === null ? undefined : rules.find((r) => r['id'] === item.ruleId);
    if (item.applicability === 'BY_RULE' && rule !== undefined) {
      decl['applicability'] = 'activated_by_rule';
      const activate = Array.isArray(rule['activate']) ? (rule['activate'] as string[]) : [];
      if (!activate.includes(id)) rule['activate'] = [...activate, id];
    } else if (item.applicability === 'ALWAYS') {
      decl['applicability'] = 'always';
    } else {
      decl['applicability'] = 'conditional';
      decl['when'] = OBLIGATION_PLACEHOLDER;
      placeholder = 'CONDITION';
      draft.review({
        kind: 'UNBOUND_CONDITION',
        severity: 'BLOCKING',
        code: item.applicability === 'BY_RULE' ? 'RULE_UNKNOWN' : 'OBLIGATION_CONDITION',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail:
          'Write when this obligation applies as an expression; its condition is a placeholder.',
      });
    }
    const contract = item.evidenceContract;
    if (contract !== null && contractKnown(draft, contract)) {
      decl['evidenceContract'] = contract;
      draft.contractsUsed.add(contract);
      // An approval that meets the obligation must see the evidence too.
      for (const at of new Set([nodeId, approval ?? nodeId])) {
        requireEvidence(draft, at, contract, decl['applicability'] === 'always' ? null : id);
      }
    } else if (contract !== null) {
      unboundContract(draft, item.itemId, item.refs);
    }
    if (approvalRole !== undefined && approval !== undefined) decl['approvalRole'] = approvalRole;
    else if (approvalRole !== undefined) {
      draft.review({
        kind: 'UNKNOWN_REFERENCE',
        severity: 'BLOCKING',
        code: 'OBLIGATION_APPROVAL_MISSING',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail:
          'The source asks a role to approve this, but no approval by that role follows the step; add one.',
      });
    }
    if (item.waivable !== 'UNSTATED') decl['waivable'] = item.waivable === 'YES';
    decl['provenance'] = provenanceOf(draft.ctx, item.refs, item.grounding);
    decl[MARKER] = markerOf(draft.ctx, item.itemId, item.grounding, {
      ...(placeholder === undefined ? {} : { placeholder }),
      ...(item.conditionText === null ? {} : { conditionText: item.conditionText }),
    });
    obligations[id] = decl;
    draft.mapSource(`/obligations/${id}`, item.refs);
  }
}

function unboundContract(draft: Draft, itemId: string, refs: readonly GroundedRef[]): void {
  draft.review({
    kind: 'UNBOUND_EVIDENCE_CONTRACT',
    severity: 'BLOCKING',
    code: 'UNKNOWN_EVIDENCE_CONTRACT',
    clauseIds: refs.map((r) => r.clauseId),
    item: itemId,
    detail: 'The evidence names no contract of the package; choose one before publication.',
  });
}

/** Adds an evidence requirement to a node once per contract. */
function requireEvidence(
  draft: Draft,
  nodeId: string,
  contract: string,
  obligation: string | null,
): void {
  const node = draft.node(nodeId);
  if (node === undefined) return;
  const evidence = Array.isArray(node['evidence']) ? (node['evidence'] as Json[]) : [];
  if (evidence.some((e) => e['contract'] === contract)) return;
  node['evidence'] = [
    ...evidence,
    { contract, requiredWhen: obligation === null ? 'always' : { obligation } },
  ];
}

function addEvidence(draft: Draft, items: DraftItems): void {
  const obligations = draft.record('obligations');
  for (const item of items.evidence) {
    const nodeId = draft.stepIds.get(item.stepKey) ?? item.stepKey;
    if (draft.node(nodeId) === undefined) {
      draft.review({
        kind: 'UNKNOWN_REFERENCE',
        severity: 'ADVISORY',
        code: 'EVIDENCE_STEP_UNKNOWN',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail: 'The evidence names a step that does not exist; it was left out.',
      });
      continue;
    }
    const contract = item.contract;
    if (contract === null || !contractKnown(draft, contract)) {
      unboundContract(draft, item.itemId, item.refs);
      continue;
    }
    draft.contractsUsed.add(contract);
    const obligationId =
      item.obligationKey === null
        ? undefined
        : (draft.obligationIds.get(item.obligationKey) ??
          (obligations[item.obligationKey] === undefined ? undefined : item.obligationKey));
    const decl =
      obligationId === undefined ? undefined : (obligations[obligationId] as Json | undefined);
    const conditional = decl !== undefined && decl['applicability'] !== 'always';
    requireEvidence(draft, nodeId, contract, conditional ? (obligationId ?? null) : null);
  }
}

/** New evidence steps without any contract become tasks: an evidence step needs one. */
function settleEvidenceSteps(draft: Draft, items: DraftItems): void {
  const newIds = new Set(draft.stepIds.values());
  for (const node of draft.nodes) {
    if (!newIds.has(node.id) || node.type !== 'evidence_collection') continue;
    const evidence = Array.isArray(node['evidence']) ? (node['evidence'] as Json[]) : [];
    if (evidence.length > 0) {
      node['onFailure'] = { raise: draft.evidenceException() };
      continue;
    }
    node.type = 'human_task';
    delete node['evidence'];
    node['outcomes'] = ['COMPLETED'];
    const marker = node[MARKER] as Json | undefined;
    if (marker !== undefined) marker['placeholder'] = 'EVIDENCE_CONTRACT';
    const item = items.steps.find((s) => draft.stepIds.get(s.key) === node.id);
    draft.review({
      kind: 'UNBOUND_EVIDENCE_CONTRACT',
      severity: 'BLOCKING',
      code: 'EVIDENCE_STEP_WITHOUT_CONTRACT',
      clauseIds: item?.refs.map((r) => r.clauseId) ?? [],
      item: item?.itemId ?? null,
      detail: 'No contract of the package fits this evidence step, so it is a task for now.',
    });
  }
}

function addPolicies(draft: Draft, items: DraftItems): void {
  if (items.policies.length === 0 && items.separations.length === 0) return;
  const policies = (
    typeof draft.doc['policies'] === 'object' && draft.doc['policies'] !== null
      ? draft.doc['policies']
      : (draft.doc['policies'] = {})
  ) as Json;
  if (items.policies.length > 0) {
    const authority = (policies['approvalAuthority'] ?? {}) as Json;
    for (const item of items.policies) {
      authority[item.policy] =
        item.policy === 'authorPublisherSeparation' ? 'required' : 'forbidden';
      draft.mapSource('/policies/approvalAuthority', item.refs);
    }
    policies['approvalAuthority'] = authority;
    if (authority['requesterSelfApproval'] === 'forbidden') {
      for (const node of draft.nodes) {
        if (node.type !== 'approval' || !new Set(draft.stepIds.values()).has(node.id)) continue;
        node['sod'] = { ...(node['sod'] ?? {}), forbidRequester: true };
      }
    }
  }
  const existing = Array.isArray(policies['separationOfDuties'])
    ? (policies['separationOfDuties'] as Json[])
    : [];
  for (const item of items.separations) {
    const nodes = [
      ...new Set(
        item.stepKeys
          .map((k) => draft.stepIds.get(k) ?? k)
          .filter((id) => draft.node(id) !== undefined),
      ),
    ];
    if (nodes.length < 2) {
      draft.review({
        kind: 'UNKNOWN_REFERENCE',
        severity: 'ADVISORY',
        code: 'SEPARATION_STEPS_UNKNOWN',
        clauseIds: item.refs.map((r) => r.clauseId),
        item: item.itemId,
        detail:
          'The separation of duties names fewer than two steps of the draft; it was left out.',
      });
      continue;
    }
    const id = uniqueId(item.key, new Set(existing.map((s) => String(s['id']))));
    existing.push({ id, kind: 'distinct_performers', nodes });
    draft.mapSource(`/policies/separationOfDuties/${String(existing.length - 1)}`, item.refs);
  }
  if (existing.length > 0) policies['separationOfDuties'] = existing;
}

function rulesOf(doc: Json): Json[] {
  const block = doc['decisionRules'];
  if (typeof block !== 'object' || block === null) return [];
  const rules = (block as Json)['rules'];
  return Array.isArray(rules) ? (rules as Json[]) : [];
}

function setImport(draft: Draft): void {
  const { vocabulary } = draft.ctx;
  const needed = packageVersionFor(vocabulary, draft.contractsUsed);
  const imports = Array.isArray(draft.doc['imports']) ? (draft.doc['imports'] as Json[]) : [];
  const entry = imports.find((i) => i['package'] === vocabulary.package.name);
  if (entry === undefined) {
    imports.push({
      package: vocabulary.package.name,
      version: needed,
      integrity: IMPORT_INTEGRITY,
    });
  } else if (
    typeof entry['version'] !== 'string' ||
    compareVersions(needed, entry['version']) > 0
  ) {
    entry['version'] = needed;
  }
  draft.doc['imports'] = imports;
}

/** Ends the assembler created that nothing leads to are removed (an unreachable node fails). */
function pruneEnds(draft: Draft, created: ReadonlySet<string>): void {
  const targets = new Set(draft.transitions.map((t) => t.to));
  const handlers = new Set(
    Object.values(draft.record('exceptions')).map((e) => String((e as Json)['handler'])),
  );
  draft.doc['steps'] = draft.nodes.filter(
    (n) => !created.has(n.id) || targets.has(n.id) || handlers.has(n.id),
  );
  if (Object.keys(draft.record('exceptions')).length === 0) delete draft.doc['exceptions'];
  if (Object.keys(draft.record('obligations')).length === 0) delete draft.doc['obligations'];
}

function finish(draft: Draft, kind: 'FULL' | 'PATCH'): Assembled {
  setImport(draft);
  const metadata = (
    typeof draft.doc['metadata'] === 'object' && draft.doc['metadata'] !== null
      ? draft.doc['metadata']
      : {}
  ) as Json;
  const sourceMap = (metadata['sourceMap'] ?? { entries: [] }) as { entries: Json[] };
  sourceMap.entries = [...sourceMap.entries, ...draft.sourceMap];
  const refs = Array.isArray(metadata['sourceRefs']) ? (metadata['sourceRefs'] as Json[]) : [];
  const { source } = draft.ctx;
  if (!refs.some((r) => r['snapshotId'] === source.snapshotId)) {
    refs.push({
      sourceId: source.sourceId,
      snapshotId: source.snapshotId,
      version: source.version,
    });
  }
  draft.doc['metadata'] = {
    ...metadata,
    ...(metadata['origin'] === undefined ? { origin: 'EXTRACTION' } : {}),
    sourceRefs: refs,
    ...(sourceMap.entries.length === 0 ? {} : { sourceMap }),
  };
  draft.doc[MARKER] = {
    provenanceClass: draft.ctx.provenanceClass,
    runId: draft.ctx.runId,
    mode: draft.ctx.mode,
    kind,
    snapshotId: source.snapshotId,
    model: draft.ctx.model,
    promptHash: draft.ctx.promptHash,
  };
  return { document: draft.doc, reviews: draft.reviews, placed: placementsOf(draft.doc) };
}

/** Every marked element's pointer, by the item it was made from. */
export function placementsOf(doc: Json): Map<string, string> {
  const placed = new Map<string, string>();
  const note = (value: unknown, pointer: string) => {
    const marker = (value as Json | undefined)?.[MARKER] as Json | undefined;
    const item = marker?.['item'];
    if (typeof item === 'string' && !placed.has(item)) placed.set(item, pointer);
  };
  for (const key of ['roles', 'obligations'] as const) {
    const record = doc[key];
    if (typeof record === 'object' && record !== null) {
      for (const [id, value] of Object.entries(record)) note(value, `/${key}/${id}`);
    }
  }
  for (const key of ['steps', 'transitions'] as const) {
    const list = doc[key];
    if (Array.isArray(list))
      list.forEach((value, i) => {
        note(value, `/${key}/${String(i)}`);
      });
  }
  return placed;
}

/** A full draft: an empty procedure of the vocabulary's domain, then every item. */
export function assembleFull(ctx: AssemblyContext, items: DraftItems): Assembled {
  const success = items.ends.find((e) => e.outcome === 'success');
  const failure = items.ends.find((e) => e.outcome === 'exception');
  const endNode = (
    item: Grounded<EndItem> | undefined,
    fallbackId: string,
    name: string,
    outcome: string,
  ): PdlNode => ({
    id: item === undefined ? fallbackId : uniqueId(item.key, new Set(['start'])),
    type: 'end',
    name: item?.name ?? name,
    outcome,
    ...(item === undefined
      ? {}
      : {
          provenance: provenanceOf(ctx, item.refs, item.grounding),
          [MARKER]: markerOf(ctx, item.itemId, item.grounding),
        }),
  });
  const done = endNode(success, 'endCompleted', 'Completed', 'success');
  const rejected = endNode(failure, 'endRejected', 'Rejected', 'exception');
  if (rejected.id === done.id) rejected.id = `${done.id}2`;
  const doc: Json = {
    schemaVersion: '1.1',
    key: ctx.procedure.key,
    releaseVersion: ctx.procedure.releaseVersion,
    name: ctx.procedure.name,
    description:
      'Drafted from a source snapshot. Every marked element is a suggestion until a person accepts or edits it.',
    domain: ctx.vocabulary.domain,
    imports: [],
    roles: {},
    obligations: {},
    completion: {
      requireAllApplicableExecutionGateObligations: true,
      exceptionGrantsQualification: false,
    },
    steps: [{ id: 'start', type: 'start', name: 'Start' }, done, rejected],
    transitions: [{ id: 't01', from: 'start', to: done.id }],
    metadata: { origin: 'EXTRACTION', tags: ['drafted'] },
  };
  const draft = new Draft(ctx, doc);
  addRoles(draft, items);
  addSteps(draft, items, 'SEQUENTIAL');
  addObligations(draft, items);
  addEvidence(draft, items);
  settleEvidenceSteps(draft, items);
  addPolicies(draft, items);
  pruneEnds(draft, new Set([done.id, rejected.id]));
  if (Object.keys(draft.record('roles')).length === 0) delete doc['roles'];
  return finish(draft, 'FULL');
}

/**
 * The next version of a published document: the base with the items merged in. Base elements are
 * never removed or rewritten, except the forward transition a new step is inserted into, rules
 * that now activate a new obligation, and the package import, raised to the version the new
 * contracts need. The release version moves to the next minor.
 */
export function assemblePatch(ctx: AssemblyContext, base: Json, items: DraftItems): Assembled {
  const doc = structuredClone(base);
  Reflect.deleteProperty(doc, MARKER);
  const next = bumpMinor(doc['releaseVersion']);
  if (next !== undefined) doc['releaseVersion'] = next;
  const draft = new Draft(ctx, doc);
  addRoles(draft, items);
  addSteps(draft, items, 'AFTER');
  addObligations(draft, items);
  addEvidence(draft, items);
  settleEvidenceSteps(draft, items);
  addPolicies(draft, items);
  return finish(draft, 'PATCH');
}
