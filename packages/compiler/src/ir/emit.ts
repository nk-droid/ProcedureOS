import { CANONICAL_ENUMS, sha256Canonical, type Sha256 } from '@procedureos/contracts';
import {
  EVAL_LIMITS,
  nodeOutcomeTokens,
  typeOfDecl,
  WAIVER_MAX_DURATION,
  type ExprType,
  type IRExpr,
  type PdlNode,
  type TypedDecl,
  type TypeScope,
} from '@procedureos/pdl';
import { obligationLifecycle } from '../analyses/obligations.js';
import type { Cfg } from '../cfg/graph.js';
import type { NormalizedOutcome, NormalizedProcedure, RouteClass } from '../normalize/normalize.js';
import { nodeBindings, type CompiledExpressions } from '../pipeline/expressions.js';
import type { Resolution } from '../resolve/resolve.js';
import { COMPILER_VERSION, IR_VERSION } from '../version.js';
import { sealIR, type ArtifactHashes, type UnhashedIR } from './hashes.js';
import type { IRNode, IROutcome, IRProvenanceEntry, IRType, ProcedureIR } from './ir.schema.js';

/**
 * IR emitter (design §4.7, S06-DR-054/055, T06-030): builds `ProcedureIR` from the normalized
 * document, the resolved environment and the compiled expressions. Collections are sorted by ID
 * (rules keep declared order), defaults are explicit and policy tokens are UPPER_SNAKE. Emitted
 * only for a compilation without errors.
 */

export type EmitInput = {
  readonly model: NormalizedProcedure;
  readonly cfg: Cfg;
  readonly resolution: Resolution;
  readonly scope: TypeScope;
  readonly expressions: CompiledExpressions;
  readonly sourceHash: Sha256;
  readonly optionsHash: Sha256;
  readonly features: readonly string[];
  readonly provenance: readonly IRProvenanceEntry[];
};

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (values: Iterable<string>) => [...new Set(values)].sort(byKey);
/** `run_start` → `RUN_START`, `decisionRules` → `DECISION_RULES`. */
export const snake = (token: string) => token.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
const entries = <T>(record: Readonly<Record<string, T>> | undefined): [string, T][] =>
  Object.entries(record ?? {}).sort(([a], [b]) => byKey(a, b));

const METHODS = [...CANONICAL_ENUMS.EvidenceVerificationMethod].sort(byKey);

/** The feature flags each R2 construct needs at runtime (S06-DR-021). */
function nodeFeatures(node: PdlNode): string[] {
  if (node.type === 'wait') return ['pdl.timers'];
  if (node.type === 'subprocedure') return ['pdl.subprocedures'];
  if (node.type === 'compensation') return ['pdl.compensation'];
  if (node.type === 'approval' && node.mode !== undefined && node.mode !== 'single') {
    return ['pdl.quorumApprovals'];
  }
  return [];
}

export function irType(type: ExprType): IRType {
  const out: IRType = {
    kind: type.kind === 'any' ? 'object' : type.kind,
    nullable: type.kind === 'any' || type.nullable,
  };
  if (type.values !== undefined) out.values = [...type.values];
  if (type.of !== undefined) out.of = irType(type.of);
  if (type.fields !== undefined) {
    out.fields = Object.fromEntries(entries(type.fields).map(([k, v]) => [k, irType(v)]));
  }
  if (type.schemaRef !== undefined) out.schemaRef = type.schemaRef;
  return out;
}

function irExpr(expr: IRExpr): ProcedureIR['edges'][number]['guard'] & object {
  return {
    src: expr.src,
    ast: expr.ast,
    type: irType(expr.type),
    refs: [...expr.refs],
    contextRefs: [...expr.contextRefs],
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function provenanceStrings(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.flatMap((item) => {
    if (typeof item === 'string') return [item];
    return isRecord(item) && typeof item['clause'] === 'string' ? [item['clause']] : [];
  });
}

export function emitIR(input: EmitInput): { ir: ProcedureIR; hashes: ArtifactHashes } {
  const { model, cfg, resolution, scope, expressions } = input;
  const document = model.document;
  const lookups = resolution.lookups;
  const labels: Record<string, string> = {};
  const label = (key: string, text: string | undefined) => {
    if (text !== undefined) labels[key] = text;
    return { key };
  };
  const expr = (pointer: string) => {
    const compiled = expressions.byPointer.get(pointer) ?? null;
    return compiled === null ? null : irExpr(compiled);
  };
  const required = (pointer: string) => {
    const compiled = expr(pointer);
    if (compiled === null) throw new Error(`IR emission needs a valid expression at ${pointer}`);
    return compiled;
  };
  const hashOf = (ref: string): Sha256 => resolution.entry(ref)?.hash ?? sha256Canonical(ref);
  const typeOf = (decl: TypedDecl) => irType(typeOfDecl(decl, lookups, false));

  const inputs = entries(document.inputs).map(([name, decl]) => ({
    name,
    type: typeOf(decl),
    required: decl.required === true,
    default: decl.default ?? null,
    sensitivity: decl.sensitivity ?? 'INTERNAL',
    label: label(`inputs.${name}.label`, decl.label),
  }));
  const outputs = entries(document.outputs).map(([name, decl]) => ({
    name,
    type: typeOf(decl),
    required: decl.required === true,
    default: null,
    sensitivity: 'INTERNAL' as const,
    label: label(`outputs.${name}.label`, decl.label),
    from: required(`/outputs/${name}/from`),
  }));
  const variables = entries(document.variables).map(([name, decl]) => ({
    name,
    type: typeOf(decl),
    required: false,
    default: decl.initial ?? null,
    sensitivity: decl.sensitivity ?? 'INTERNAL',
    label: label(`variables.${name}.label`, decl.label),
  }));
  const roles = entries(document.roles).map(([key, role]) => ({
    key,
    mappingKey: role.binding.slice('role-mapping:'.length),
    minMembers: role.minMembers ?? 1,
    allowGroups: role.allowGroups ?? true,
    label: label(`roles.${key}.label`, role.label),
  }));

  const policies = document.policies;
  const authority = policies?.approvalAuthority;
  const defaultLifecycle = policies?.activatedObligations?.defaultLifecycle ?? 'execution_gate';
  const irPolicies: ProcedureIR['policies'] = {
    requesterSelfApproval: authority?.requesterSelfApproval === 'allowed' ? 'ALLOWED' : 'FORBIDDEN',
    evidencePerformerSoleApproval:
      authority?.evidencePerformerSoleApproval === 'allowed' ? 'ALLOWED' : 'FORBIDDEN',
    authorPublisherSeparation:
      authority?.authorPublisherSeparation === 'tenant_default' ? 'TENANT_DEFAULT' : 'REQUIRED',
    obligationRetirement: 'EXPLICIT_AUTHORIZED_DISPOSITION',
    preserveOriginalDecision: true,
    defaultLifecycle:
      defaultLifecycle === 'execution_gate' ? 'EXECUTION_GATE' : 'QUALIFICATION_CONDITION',
    waivers: {
      requireExpiry: true,
      maxDuration: policies?.waivers?.maxDuration ?? WAIVER_MAX_DURATION,
      approverRole: policies?.waivers?.approverRole ?? null,
    },
    separationOfDuties: [...(policies?.separationOfDuties ?? [])]
      .sort((a, b) => byKey(a.id, b.id))
      .map((sod) => ({
        id: sod.id,
        kind: 'DISTINCT_PERFORMERS' as const,
        nodes: sorted(sod.nodes),
      })),
  };

  const scopeDecl = document.qualificationScope;
  const qualificationScope: ProcedureIR['qualificationScope'] =
    scopeDecl === undefined
      ? null
      : {
          kind: scopeDecl.kind,
          subjectKind: null,
          bindings: Object.fromEntries(
            entries(scopeDecl.bindings).map(([name]) => [
              name,
              required(`/qualificationScope/bindings/${name}`),
            ]),
          ),
          missingDimension: 'REQUIRE_IDENTITY_REVIEW',
          broadening: 'EXPLICIT_REVIEWED_SCOPE_VERSION_ONLY',
          membershipRef: scopeDecl.membership?.ref ?? null,
        };

  const contract = document.contextContract;
  let contextContract: ProcedureIR['contextContract'] = null;
  if (contract !== undefined) {
    if ('ref' in contract) {
      const found = resolution.entry(contract.ref);
      contextContract = {
        ref: contract.ref,
        contentHash: found?.hash ?? sha256Canonical(contract.ref),
        normalized: found?.content ?? null,
      };
    } else {
      contextContract = {
        ref: `context-contract:${document.key}@${contract.version}`,
        contentHash: sha256Canonical(contract),
        normalized: contract,
      };
    }
  }
  const requiredFacts = new Set(model.requiredFacts ?? []);
  const contextFacts = entries(document.contextFacts).map(([root, fact]) => ({
    root,
    schemaRef: fact.type,
    schemaHash: hashOf(fact.type),
    fields: entries(fact.fields).map(([name, decl]) => ({
      name,
      type: typeOf(decl),
      required: requiredFacts.has(`${root}.${name}`),
      sources: [...(fact.sources ?? [])],
      maxAgeSeconds: fact.maxAgeSeconds ?? null,
    })),
  }));

  const block = model.decisionRules;
  const classes: Record<string, RouteClass> = {
    ...(block === null ? {} : resolution.routeClasses(block.outputType)),
    ...block?.routeClasses,
  };
  const outcome = (source: NormalizedOutcome): IROutcome => ({
    route: source.route,
    routeClass: classes[source.route] ?? 'HOLD',
    permittedDispositions: sorted(source.permittedDispositions),
    activate: sorted(source.activate),
  });
  const ruleNodes = model.nodes.filter((node) => node.evaluate === 'decisionRules');
  const sourceRules = document.decisionRules?.rules ?? [];
  const factType = (path: string): IRType => {
    const [root = '', field = ''] = path.split('.');
    const type = scope.roots.get(root)?.type.fields?.[field];
    return type === undefined ? { kind: 'object', nullable: true } : irType(type);
  };
  const otherwise = block?.otherwise ?? null;
  const decisionRules: ProcedureIR['decisionRules'] =
    block === null || otherwise === null || document.decisionRules === undefined
      ? null
      : {
          evaluation: 'FIRST_MATCH_IN_DECLARED_ORDER',
          output: {
            name: document.decisionRules.output.name,
            schemaRef: block.outputType,
            schemaHash: hashOf(block.outputType),
            fields: [...document.decisionRules.output.fields],
          },
          routeClasses: Object.fromEntries(entries(classes)),
          evaluatedAt: sorted(ruleNodes.map((node) => node.id)),
          otherwise: outcome(otherwise),
          rules: block.rules.map((rule, order) => {
            const when = required(`${rule.pointer}/when`);
            const appliesWhen = expr(`${rule.pointer}/appliesTo/when`);
            const source = sourceRules.find((r) => r.id === rule.id);
            const paths = sorted([...when.contextRefs, ...(appliesWhen?.contextRefs ?? [])]);
            return {
              id: rule.id,
              order,
              when,
              inputs: paths.map((path) => ({
                path,
                type: factType(path),
                required: requiredFacts.has(path),
                factRoot: path.includes('.') ? (path.split('.')[0] ?? null) : null,
              })),
              outcomes: {
                TRUE: outcome(rule),
                FALSE: 'NEXT' as const,
                UNKNOWN: rule.onUnknown === null ? ('NEXT' as const) : outcome(rule.onUnknown),
              },
              appliesTo:
                source?.appliesTo === undefined
                  ? null
                  : { scopeKinds: sorted(source.appliesTo.scopeKinds ?? []), when: appliesWhen },
              provenance: provenanceStrings(source?.provenance),
              rationale: source?.rationale === undefined ? null : { ...source.rationale },
            };
          }),
        };

  const activatedBy = new Map<string, string[]>();
  for (const rule of block?.rules ?? []) {
    for (const id of [...rule.activate, ...(rule.onUnknown?.activate ?? [])]) {
      activatedBy.set(id, [...(activatedBy.get(id) ?? []), rule.id]);
    }
  }
  for (const id of block?.otherwise?.activate ?? []) {
    activatedBy.set(id, [...(activatedBy.get(id) ?? []), 'otherwise']);
  }
  const obligations = entries(document.obligations).map(([id, obligation]) => ({
    id,
    label: label(`obligations.${id}.label`, obligation.label),
    applicability: {
      kind: snake(
        obligation.applicability,
      ) as ProcedureIR['obligations'][number]['applicability']['kind'],
      when: expr(`/obligations/${id}/when`),
      activatedBy: sorted(activatedBy.get(id) ?? []),
    },
    lifecycle:
      obligationLifecycle(model, obligation) === 'execution_gate'
        ? ('EXECUTION_GATE' as const)
        : ('QUALIFICATION_CONDITION' as const),
    satisfiedBy: {
      node: obligation.node,
      evidenceContract: obligation.evidenceContract ?? null,
      approvalRole: obligation.approvalRole ?? null,
      approvalOutcome:
        cfg.nodes.get(obligation.node)?.type === 'approval' ? ('APPROVE' as const) : null,
    },
    waivable: obligation.waivable === true,
    owner: obligation.owner ?? null,
    dueWithin: obligation.dueWithin ?? null,
    breachPolicy: obligation.breachPolicy === undefined ? null : snake(obligation.breachPolicy),
    retirement: 'EXPLICIT_AUTHORIZED_DISPOSITION' as const,
    preserveOriginalDecision: true as const,
    provenance: provenanceStrings(obligation.provenance),
  }));

  const evidenceRequirements = model.nodes
    .flatMap((node) =>
      (node.source.evidence ?? []).map((requirement) => {
        const content = resolution.entry(requirement.contract)?.content;
        const methods = isRecord(content) ? content['acceptableVerificationMethods'] : undefined;
        const reviewer = isRecord(content) ? content['reviewerRole'] : undefined;
        const when = requirement.requiredWhen;
        return {
          id: `${node.id}:${requirement.contract}`,
          node: node.id,
          contractRef: requirement.contract,
          contractHash: hashOf(requirement.contract),
          requiredWhen:
            typeof when === 'object'
              ? { kind: 'OBLIGATION_ACTIVE' as const, obligation: when.obligation }
              : { kind: 'ALWAYS' as const },
          minItems: requirement.minItems ?? 1,
          acceptableMethods: METHODS.filter((m) => Array.isArray(methods) && methods.includes(m)),
          reviewerRole: typeof reviewer === 'string' ? reviewer : null,
        };
      }),
    )
    .sort((a, b) => byKey(a.id, b.id));

  const satisfies = new Map<string, string[]>();
  for (const obligation of obligations) {
    const node = obligation.satisfiedBy.node;
    satisfies.set(node, [...(satisfies.get(node) ?? []), obligation.id]);
  }
  const outgoingRoutes = (id: string) =>
    sorted(cfg.outgoing(id).flatMap((edge) => (edge.token === null ? [] : [edge.token])));
  const nodes: IRNode[] = [...model.nodes]
    .sort((a, b) => byKey(a.id, b.id))
    .map((node) => {
      const source = node.source;
      const bindings = nodeBindings(source);
      const assigned = source.type === 'human_task' || source.type === 'evidence_collection';
      const checkpoint = source.checkpoint;
      return {
        id: node.id,
        type: node.type,
        name: label(`nodes.${node.id}.name`, source.name),
        controlled: node.controlled,
        outcomes:
          node.type === 'decision'
            ? node.evaluate === 'decisionRules'
              ? outgoingRoutes(node.id)
              : []
            : nodeOutcomeTokens(source),
        assignment: assigned
          ? {
              role: source.assignment.role,
              strategy: snake(source.assignment.strategy ?? 'role_queue') as 'ROLE_QUEUE',
              fromInput: expr(`${node.pointer}/assignment/fromInput`),
            }
          : null,
        config: nodeConfig(node.pointer, source, expr, hashOf, label),
        inputs: Object.fromEntries(
          entries(bindings.inputs).map(([k]) => [k, required(`${node.pointer}/inputs/${k}`)]),
        ),
        set: Object.fromEntries(
          entries(bindings.set).map(([k]) => [k, required(`${node.pointer}/set/${k}`)]),
        ),
        evidence: sorted((source.evidence ?? []).map((e) => e.contract)),
        satisfies: sorted(satisfies.get(node.id) ?? []),
        checkpoint:
          checkpoint === undefined
            ? null
            : snake(typeof checkpoint === 'string' ? checkpoint : checkpoint.checkpoint),
        retry:
          source.type === 'service_action' && source.retry !== undefined
            ? normalizeRetry(source.retry)
            : null,
        timeout: timeoutOf(source),
        onFailure: source.onFailure === undefined ? null : { raise: source.onFailure.raise },
        due: source.due ?? null,
        replaces: sorted(source.replaces ?? []),
        features: nodeFeatures(source),
      };
    });

  const edges = [...model.edges]
    .sort((a, b) => byKey(a.id, b.id))
    .map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      on:
        edge.on ??
        (edge.isDefault ? 'DEFAULT' : edge.when !== null ? 'GUARD' : defaultToken(cfg, edge.from)),
      guard: expr(`${edge.pointer}/when`),
      priority: edge.priority,
      isDefault: edge.isDefault,
      label:
        edge.source.label === undefined
          ? null
          : label(`transitions.${edge.id}.label`, edge.source.label),
      loop: null,
    }));

  const terminals = { success: [], exception: [], failure: [], cancelled: [] } as Record<
    'success' | 'exception' | 'failure' | 'cancelled',
    string[]
  >;
  for (const node of nodes) {
    const outcomeKind = model.nodes.find((n) => n.id === node.id)?.endOutcome;
    if (
      outcomeKind === 'success' ||
      outcomeKind === 'exception' ||
      outcomeKind === 'failure' ||
      outcomeKind === 'cancelled'
    ) {
      terminals[outcomeKind].push(node.id);
    }
  }
  const parallelRegions = model.nodes
    .flatMap((node) => (node.source.type === 'parallel_join' ? [node.source] : []))
    .sort((a, b) => byKey(a.id, b.id))
    .map((join) => ({
      split: join.split,
      join: join.id,
      branches: sorted(cfg.outgoing(join.split).map((edge) => edge.to)),
      policy: join.policy,
      n: join.n ?? null,
      onRemaining: join.onRemaining === undefined ? null : (snake(join.onRemaining) as 'CANCEL'),
      failurePolicy: snake(join.failurePolicy ?? 'wait_all') as 'WAIT_ALL',
    }));

  const CHECKPOINT_KINDS = {
    run_start: 'RUN_START',
    controlled_approval: 'CONTROLLED_APPROVAL',
    qualification_decision: 'QUALIFICATION_DECISION',
    external_application_if_configured: 'EXTERNAL_APPLICATION',
  } as const;
  const checkpointNodes = new Map<keyof typeof CHECKPOINT_KINDS, Set<string>>();
  const addCheckpoint = (kind: keyof typeof CHECKPOINT_KINDS, ids: readonly string[]) =>
    checkpointNodes.set(kind, new Set([...(checkpointNodes.get(kind) ?? []), ...ids]));
  for (const entry of document.revalidationCheckpoints ?? []) {
    if (typeof entry === 'string') addCheckpoint(entry, []);
    else addCheckpoint(entry.checkpoint, entry.nodes);
  }
  for (const node of model.nodes) {
    const checkpoint = node.source.checkpoint;
    if (checkpoint === undefined) continue;
    addCheckpoint(typeof checkpoint === 'string' ? checkpoint : checkpoint.checkpoint, [node.id]);
  }
  const checkpoints = (Object.keys(CHECKPOINT_KINDS) as (keyof typeof CHECKPOINT_KINDS)[])
    .filter((kind) => checkpointNodes.has(kind))
    .map((kind) => ({
      kind: CHECKPOINT_KINDS[kind],
      nodes: sorted(checkpointNodes.get(kind) ?? []),
    }));

  const change = document.onMaterialContextChange;
  const decisionAuthority = document.decisionAuthority;
  const completion = document.completion;
  const effectivity = document.effectivity;
  const exceptions = entries(document.exceptions).map(([id, exception]) => ({
    id,
    classification: exception.classification,
    severity: snake(exception.severity) as 'MINOR',
    handler: exception.handler,
    raiseDeviation: exception.raiseDeviation === true,
    waiver:
      exception.waiver === undefined
        ? null
        : {
            permits: sorted(exception.waiver.permits),
            approverRole: exception.waiver.approverRole,
            maxDuration: exception.waiver.maxDuration,
          },
  }));

  label('procedure.name', document.name);
  label('procedure.description', document.description);
  const features = sorted([...input.features, ...(document.features ?? [])]);
  const unhashed: UnhashedIR = {
    irVersion: IR_VERSION,
    pdlSchemaVersion: '1.1',
    compiler: {
      name: '@procedureos/compiler',
      version: COMPILER_VERSION,
      optionsHash: input.optionsHash,
      features,
      evaluatorProfile: {
        decimalPrecision: 34,
        rounding: 'HALF_EVEN',
        stepLimit: EVAL_LIMITS.steps,
        collectionLimit: EVAL_LIMITS.collectionItems,
        stringLimit: EVAL_LIMITS.stringChars,
      },
    },
    procedure: {
      key: document.key,
      releaseVersion: document.releaseVersion,
      domain: document.domain,
      name: { key: 'procedure.name' },
      description: { key: 'procedure.description' },
    },
    inputs,
    outputs,
    variables,
    roles,
    policies: irPolicies,
    evaluationContext:
      document.evaluationContext === undefined
        ? null
        : {
            evaluationTimeSource: 'TRUSTED_RUNTIME_PER_EVALUATION',
            retryAndReplay: 'REUSE_RECORDED_EVALUATION_TIME',
          },
    qualificationScope,
    contextContract,
    contextFacts,
    decisionRules,
    obligations,
    evidenceRequirements,
    evidenceContracts: [...(document.evidenceContracts ?? [])]
      .map((def) => ({
        ref: `evidence:${def.key}@${def.version}`,
        contentHash: sha256Canonical(def),
        normalized: def,
      }))
      .sort((a, b) => byKey(a.ref, b.ref)),
    forms: [...(document.forms ?? [])]
      .map((form) => ({
        ref: form.version === undefined ? form.id : `form:${form.id}@${form.version}`,
        contentHash: sha256Canonical(form),
        normalized: form,
      }))
      .sort((a, b) => byKey(a.ref, b.ref)),
    nodes,
    edges,
    graph: {
      entry: cfg.entry ?? '',
      terminals: {
        success: sorted(terminals.success),
        exception: sorted(terminals.exception),
        failure: sorted(terminals.failure),
        cancelled: sorted(terminals.cancelled),
      },
      loops: [],
      parallelRegions,
      topologicalOrder: [...cfg.order],
    },
    checkpoints,
    onMaterialContextChange:
      change === undefined
        ? null
        : {
            action: snake(change.action) as 'HOLD_AFFECTED_CONTROLLED_TRANSITION',
            retainPriorEvidenceAndDecisions: true,
            replan: 'AUTHORIZED_POLICY_DISPOSITION',
          },
    restrictionPolicy:
      document.restrictionPolicy === undefined ? null : { ...document.restrictionPolicy },
    decisionAuthority:
      decisionAuthority === undefined
        ? null
        : {
            mode: decisionAuthority.mode,
            actionRef: decisionAuthority.action,
            actionHash: hashOf(decisionAuthority.action),
            requires: sorted(decisionAuthority.requires.map(snake)),
            externalEffectClaim: snake(decisionAuthority.externalEffectClaim) as 'NONE',
            externalAdapterRef: decisionAuthority.externalAdapter ?? null,
            consumingProcess: decisionAuthority.consumingProcess ?? null,
          },
    completion: {
      requireAllApplicableExecutionGateObligations: true,
      requireFinalDecisionAcknowledgment: completion.requireFinalDecisionAcknowledgment === true,
      requireLinkedOngoingConditionsWithOwnerAndDueDate:
        completion.requireLinkedOngoingConditionsWithOwnerAndDueDate === true,
      fullQualificationOutcome: completion.fullQualificationOutcome ?? null,
      restrictedQualificationOutcome: completion.restrictedQualificationOutcome ?? null,
      exceptionGrantsQualification: false,
      retainOpenFindingAndFollowUp: completion.retainOpenFindingAndFollowUp === true,
    },
    changeResponsePolicy:
      document.changeResponsePolicy === undefined ? null : { ...document.changeResponsePolicy },
    effectivity:
      effectivity === undefined
        ? null
        : {
            effectiveFrom: effectivity.effectiveFrom ?? null,
            effectiveUntil: effectivity.effectiveUntil ?? null,
            applicability: expr('/effectivity/applicability'),
            supersedes: effectivity.supersedes ?? null,
          },
    exceptions,
    sla:
      document.sla === undefined
        ? null
        : {
            target: document.sla.target ?? null,
            escalations: [...(document.sla.escalations ?? [])],
          },
    labels: {
      defaultLocale: document.i18n?.defaultLocale ?? 'en-US',
      defaults: Object.fromEntries(entries(labels)),
      bundles: {},
    },
    provenance: [...input.provenance],
    dependencies: {
      imports: [...(document.imports ?? [])]
        .map((entry) => ({
          package: entry.package,
          version: entry.version,
          integrity: entry.integrity,
        }))
        .sort((a, b) => byKey(`${a.package}@${a.version}`, `${b.package}@${b.version}`)),
      refs: resolution.dependencies.map((dep) => ({ ...dep })),
      procedures: [],
    },
    requiredRuntimeFeatures: sorted(nodes.flatMap((node) => node.features)),
  };
  return sealIR(unhashed, input.sourceHash);
}

function timeoutOf(node: PdlNode): { after: string } | null {
  const timeout = 'timeout' in node ? (node.timeout as { after: string } | undefined) : undefined;
  return timeout === undefined ? null : { after: timeout.after };
}

/** The implicit outcome of an edge without `on` (single-outcome sources). */
function defaultToken(cfg: Cfg, from: string): string {
  const node = cfg.nodes.get(from);
  const [token = 'NEXT'] = node === undefined ? [] : nodeOutcomeTokens(node.source);
  return token;
}

function normalizeRetry(retry: {
  readonly maxAttempts: number;
  readonly backoff?:
    { initial: string; multiplier: number; max: string; jitter?: boolean | undefined } | undefined;
}): Record<string, unknown> {
  const backoff = retry.backoff;
  return {
    maxAttempts: retry.maxAttempts,
    backoff:
      retry.maxAttempts > 1
        ? {
            initial: backoff?.initial ?? 'PT5S',
            multiplier: backoff?.multiplier ?? 2,
            max: backoff?.max ?? 'PT10M',
            jitter: backoff?.jitter ?? true,
          }
        : null,
  };
}

/** Type-specific node configuration with explicit defaults (design §4.2). */
function nodeConfig(
  pointer: string,
  node: PdlNode,
  expr: (pointer: string) => ReturnType<typeof irExpr> | null,
  hashOf: (ref: string) => Sha256,
  label: (key: string, text: string | undefined) => { key: string },
): Record<string, unknown> {
  if (node.type === 'start') return { initiatorRoles: sorted(node.initiatorRoles ?? []) };
  if (node.type === 'human_task') {
    return { form: node.form ?? null, declaredOutcomes: node.outcomes ?? ['COMPLETED'] };
  }
  if (node.type === 'evidence_collection') return { form: node.form ?? null };
  if (node.type === 'approval') {
    return {
      approverRole: node.approverRole,
      mode: snake(node.mode ?? 'single'),
      quorum: node.quorum ?? null,
      sod: {
        forbidRequester: node.sod?.forbidRequester ?? true,
        forbidPerformersOf: sorted(node.sod?.forbidPerformersOf ?? []),
      },
      form: node.form ?? null,
      requireCommentOn: sorted(node.requireCommentOn ?? ['REJECT', 'REQUEST_CHANGES']),
    };
  }
  if (node.type === 'decision') {
    return {
      evaluate: snake(node.evaluate ?? 'conditions'),
      evaluation:
        node.evaluate === 'decisionRules' ? null : snake(node.evaluation ?? 'first_match'),
    };
  }
  if (node.type === 'service_action') {
    return {
      action: node.action,
      actionHash: hashOf(node.action),
      idempotency: snake(node.idempotency?.scope ?? 'run_node'),
      compensation: node.compensation ?? null,
    };
  }
  if (node.type === 'validation') {
    return {
      checks: node.checks.map((check, index) => ({
        id: check.id,
        when: expr(`${pointer}/checks/${String(index)}/when`),
        message: label(`nodes.${node.id}.checks.${check.id}.message`, check.message),
        severity: snake(check.severity),
      })),
    };
  }
  if (node.type === 'parallel_join') return { split: node.split, policy: node.policy };
  if (node.type === 'end') {
    return { outcome: snake(node.outcome), disposition: node.disposition ?? null };
  }
  return {};
}
