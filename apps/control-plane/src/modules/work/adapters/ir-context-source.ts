import type {
  Environment,
  HumanStepView,
  IdGenerator,
  ProcedureVersionReader,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { z } from 'zod';
import type { HumanIrContext, IrHumanNode } from '../domain/ir-types.js';
import type { IrContextSource } from '../ports/index.js';

/**
 * The tenant context the gateway's adapters read with. S10 calls `onStepActivated` without a
 * `TrustedContext`, so reads of the pinned IR and the cached role mappings run as the work
 * module's system job, scoped to the step's tenant by the transaction.
 */
export type SystemContexts = (tenantId: TenantId) => TrustedContext;

export function workSystemContexts(deps: {
  readonly environment: Environment;
  readonly ids: Pick<IdGenerator, 'next'>;
  readonly clock: { now(): TrustedContext['receivedAt'] };
}): SystemContexts {
  return (tenantId) => ({
    tenantId,
    // Reads only (the pinned IR, cached role mappings): no Atlassian call, no row written.
    workspace: 'LIVE',
    installationId: '',
    cloudId: '',
    environment: deps.environment,
    principal: { type: 'SYSTEM_JOB', jobKey: 'work.gateway' },
    surface: 'WORKER',
    tokens: { user: false, app: false },
    correlationId: deps.ids.next('cor'),
    locale: 'en',
    timezone: 'UTC',
    receivedAt: deps.clock.now(),
  });
}

const Id = z.string().min(1);
const Nullish = <T extends z.ZodType>(schema: T) => schema.nullish();

/** The IR fields S11 reads (compiler `ProcedureIRSchema`); everything else is ignored. */
const IrSlice = z.object({
  roles: z.array(z.object({ key: Id, mappingKey: Id })),
  policies: z.object({
    requesterSelfApproval: z.enum(['FORBIDDEN', 'ALLOWED']),
    evidencePerformerSoleApproval: z.enum(['FORBIDDEN', 'ALLOWED']),
  }),
  obligations: z.array(z.object({ id: Id, satisfiedBy: z.object({ node: Id }) })),
  forms: z.array(z.object({ ref: Id, contentHash: Id, normalized: z.unknown() })),
  nodes: z.array(
    z.object({
      id: Id,
      type: Id,
      assignment: Nullish(
        z.object({
          role: Id,
          strategy: Nullish(z.string()),
          fromInput: Nullish(z.object({ refs: z.array(z.string()) })),
        }),
      ),
      config: Nullish(z.record(z.string(), z.unknown())),
      due: Nullish(z.string()),
      checkpoint: Nullish(z.string()),
    }),
  ),
  checkpoints: z.array(z.object({ kind: Id, nodes: z.array(Id) })),
  labels: z.object({ defaults: z.record(z.string(), z.string()) }).optional(),
});

const unavailable = (reason: string) => new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason });

function nodeOf(node: z.infer<typeof IrSlice>['nodes'][number]): IrHumanNode {
  const { assignment } = node;
  return {
    id: node.id,
    type: node.type,
    assignment:
      assignment === null || assignment === undefined
        ? null
        : {
            role: assignment.role,
            strategy: assignment.strategy ?? null,
            fromInput: assignment.fromInput ? { refs: assignment.fromInput.refs } : null,
          },
    config: node.config ?? null,
    due: node.due ?? null,
    checkpoint: node.checkpoint ?? null,
  };
}

/**
 * `IrContextSource` over S09's `ProcedureVersionReader` (T11-012): the step's pinned version's
 * roles, policies, obligations, forms, checkpoints and node. Fails closed with
 * `DEPENDENCY_UNAVAILABLE`: an artifact whose integrity check failed, an IR outside the slice S11
 * reads, or a step whose node the IR does not have.
 */
export function procedureIrContextSource(deps: {
  readonly versions: Pick<ProcedureVersionReader, 'getArtifact'>;
  readonly contexts: SystemContexts;
}): IrContextSource {
  return {
    async load(tx: Tx, step: HumanStepView): Promise<HumanIrContext> {
      const artifact = await deps.versions.getArtifact(
        tx,
        deps.contexts(step.tenantId),
        step.procedure.versionId,
      );
      if (artifact.integrityStatus === 'INTEGRITY_FAILED') {
        throw unavailable('IR_INTEGRITY_FAILED');
      }
      const parsed = IrSlice.safeParse(artifact.ir);
      if (!parsed.success) throw unavailable('HUMAN_POLICY_IR_SHAPE');
      const ir = parsed.data;
      const node = ir.nodes.find((n) => n.id === step.nodeId);
      if (node === undefined) throw unavailable('HUMAN_POLICY_IR_NODE_MISSING');
      return {
        roles: ir.roles,
        policies: ir.policies,
        obligations: ir.obligations,
        forms: ir.forms.map((f) => ({
          ref: f.ref,
          contentHash: f.contentHash,
          normalized: f.normalized,
        })),
        node: nodeOf(node),
        checkpoints: ir.checkpoints,
        ...(ir.labels === undefined ? {} : { labels: ir.labels.defaults }),
      };
    },
  };
}
