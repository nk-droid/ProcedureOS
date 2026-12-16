import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { DOCUMENT_LIMITS } from '../../common/limits.js';
import { z } from '../../common/zod.js';
import { checkUnique } from '../refine.js';
import {
  CompensationNodeSchema,
  ServiceActionNodeSchema,
  SubprocedureNodeSchema,
  ValidationNodeSchema,
} from './automation.js';
import {
  DecisionNodeSchema,
  EndNodeSchema,
  ParallelJoinNodeSchema,
  ParallelSplitNodeSchema,
  StartNodeSchema,
  WaitNodeSchema,
} from './flow.js';
import { ApprovalNodeSchema, EvidenceCollectionNodeSchema, HumanTaskNodeSchema } from './human.js';

/** The 13 node types of design §4.2 (S06-DR-014, T06-006). */

export const NODE_TYPES = CANONICAL_ENUMS.NodeType;
export type NodeType = (typeof NODE_TYPES)[number];

export const NodeSchema = z.discriminatedUnion('type', [
  StartNodeSchema,
  HumanTaskNodeSchema,
  ApprovalNodeSchema,
  DecisionNodeSchema,
  ServiceActionNodeSchema,
  ValidationNodeSchema,
  EvidenceCollectionNodeSchema,
  WaitNodeSchema,
  ParallelSplitNodeSchema,
  ParallelJoinNodeSchema,
  SubprocedureNodeSchema,
  CompensationNodeSchema,
  EndNodeSchema,
]);
export type PdlNode = z.output<typeof NodeSchema>;

export const StepsSchema = z
  .array(NodeSchema)
  .max(DOCUMENT_LIMITS.nodes)
  .check(
    z.superRefine((steps, ctx) => {
      checkUnique(ctx, steps, (node) => node.id, 'id', 'steps');
    }),
  );

type OutcomeInfo = {
  /** Fixed outcome tokens; `human_task` may declare its own instead of `COMPLETED`. */
  readonly tokens: readonly string[];
  /** Outcomes that need a failure path (S06-DR-022). */
  readonly failure: readonly string[];
};

/** Outcome-token registry (design §4.2 table) for analyses and IR. `TIMED_OUT` needs a timeout. */
export const NODE_OUTCOMES: Readonly<Record<NodeType, OutcomeInfo>> = {
  start: { tokens: ['NEXT'], failure: [] },
  human_task: { tokens: ['COMPLETED'], failure: ['TIMED_OUT'] },
  approval: { tokens: CANONICAL_ENUMS.ApprovalOutcome, failure: ['TIMED_OUT'] },
  decision: { tokens: ['DEFAULT'], failure: [] },
  service_action: { tokens: ['SUCCEEDED', 'FAILED'], failure: ['FAILED'] },
  validation: { tokens: ['VALID', 'INVALID'], failure: ['INVALID'] },
  evidence_collection: { tokens: ['COMPLETED', 'FAILED'], failure: ['FAILED'] },
  wait: { tokens: ['RESUMED', 'TIMED_OUT'], failure: ['TIMED_OUT'] },
  parallel_split: { tokens: ['BRANCH'], failure: [] },
  parallel_join: { tokens: ['JOINED', 'JOIN_FAILED'], failure: ['JOIN_FAILED'] },
  subprocedure: {
    tokens: ['COMPLETED', 'COMPLETED_WITH_EXCEPTION', 'FAILED', 'CANCELLED'],
    failure: ['FAILED', 'CANCELLED'],
  },
  compensation: {
    tokens: ['COMPENSATED', 'COMPENSATION_FAILED'],
    failure: ['COMPENSATION_FAILED'],
  },
  end: { tokens: [], failure: [] },
};

/**
 * The outcome tokens a node can produce: declared `human_task` outcomes replace `COMPLETED`, and
 * `TIMED_OUT` is added when a timeout is declared. Decision `ROUTE:`/guarded edges are not tokens.
 */
export function nodeOutcomeTokens(node: PdlNode): string[] {
  const base =
    node.type === 'human_task' && node.outcomes !== undefined
      ? [...node.outcomes]
      : [...NODE_OUTCOMES[node.type].tokens];
  const timeout = 'timeout' in node && node.timeout !== undefined;
  if (timeout && !base.includes('TIMED_OUT')) base.push('TIMED_OUT');
  return base;
}

/** Failure-capable outcomes this node can produce (S06-DR-022). */
export function nodeFailureOutcomes(node: PdlNode): string[] {
  const tokens = nodeOutcomeTokens(node);
  return NODE_OUTCOMES[node.type].failure.filter((token) => tokens.includes(token));
}

/** Runtime feature flags of S06-DR-021 (all disabled in R1). */
export const PDL_FEATURES = [
  'pdl.timers',
  'pdl.compensation',
  'pdl.subprocedures',
  'pdl.quorumApprovals',
] as const;
export type PdlFeature = (typeof PDL_FEATURES)[number];

export type GatedConstruct = {
  readonly pointer: string;
  readonly construct: string;
  readonly feature: PdlFeature;
};

/** Gated constructs in `steps` (pointers relative to the document), for the feature-gate check. */
export function gatedNodeConstructs(steps: readonly PdlNode[]): GatedConstruct[] {
  const found: GatedConstruct[] = [];
  steps.forEach((node, index) => {
    const at = `/steps/${String(index)}`;
    if (node.type === 'wait') found.push({ pointer: at, construct: 'wait', feature: 'pdl.timers' });
    if (node.type === 'compensation') {
      found.push({ pointer: at, construct: 'compensation', feature: 'pdl.compensation' });
    }
    if (node.type === 'subprocedure') {
      found.push({ pointer: at, construct: 'subprocedure', feature: 'pdl.subprocedures' });
    }
    if ((node.type === 'human_task' || node.type === 'approval') && node.timeout !== undefined) {
      found.push({
        pointer: `${at}/timeout`,
        construct: `${node.type}.timeout`,
        feature: 'pdl.timers',
      });
    }
    if (node.type === 'approval' && (node.mode === 'quorum' || node.mode === 'sequential')) {
      found.push({
        pointer: `${at}/mode`,
        construct: `approval.mode ${node.mode}`,
        feature: 'pdl.quorumApprovals',
      });
    }
  });
  return found;
}
