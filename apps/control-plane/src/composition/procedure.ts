import { sha256Canonical } from '@procedureos/contracts';
import type { Instant, PermissionKey, SnapshotRef, TrustedContext } from '@procedureos/contracts';
import type { ComposedAuthorization } from './iam.js';
import { sodEngine } from '../modules/iam/index.js';
import type {
  AuthorizationPort,
  CoverageLedgerQuery,
  HoldQuery,
  ProcedureModuleDeps,
} from '../modules/procedure/index.js';
import { readSnapshotRef } from '../modules/source/index.js';

/**
 * IF-13 over the imported snapshots (R1, thin; PRG-DEC-02). The coverage ledger's clause decisions
 * (S04 ledger tasks) are not built, so no clause is unresolved and none is mapped; the digest and
 * the manifest's sources still come from the real snapshots the draft names: a snapshot that is
 * missing fails the submission closed. Replace with the S04 ledger when it lands.
 */
export const snapshotLedger: CoverageLedgerQuery = {
  async publicationBlockers(tx, ctx, q) {
    const refs: SnapshotRef[] = [];
    for (const snapshotId of [...q.snapshotIds].sort()) {
      const ref = await readSnapshotRef(tx, ctx.tenantId, snapshotId);
      if (ref === null) throw new Error('SOURCE_SNAPSHOT_NOT_FOUND');
      refs.push(ref);
    }
    return {
      unresolvedMaterial: [],
      digest: sha256Canonical(refs.map((r) => ({ id: r.snapshotId, hash: r.contentHash }))),
      counts: { SNAPSHOTS: refs.length },
      mappings: [],
      sources: refs.map((r) => ({
        sourceId: r.sourceId,
        snapshotId: r.snapshotId,
        versionLabel: `v${String(r.sourceVersion)}`,
      })),
    };
  },
};

/** S14 holds are not built (R2): nothing is ever held. */
export const noHolds: HoldQuery = { activeHolds: () => Promise.resolve([]) };

/**
 * IF-09 for S09: role-mapping membership from the S03 resolver (groups expanded), and the S03
 * separation-of-duties engine over the facts the caller names, with the default tenant rules.
 */
export function procedureAuthorization(
  authorization: Pick<ComposedAuthorization, 'roleMappings'>,
): AuthorizationPort {
  return {
    evaluateSod(_ctx: TrustedContext, req) {
      const subject = req.subject as {
        permission?: PermissionKey;
        versionId?: string;
        draftAuthorAccountIds?: readonly string[];
        reviews?: readonly {
          reviewerAccountId: string;
          outcome: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';
        }[];
      };
      const outcomes = sodEngine({
        permission: subject.permission ?? 'procedure.publish',
        subjects: [req.actor],
        facts: {
          kind: 'PROCEDURE_VERSION',
          procedureId: '',
          versionId: subject.versionId ?? '',
          ownerAccountIds: [],
          draftAuthorAccountIds: subject.draftAuthorAccountIds ?? [],
          reviews: subject.reviews ?? [],
          policies: {},
          loadedAt: new Date(0).toISOString() as Instant,
          loadedBy: 'procedure',
        },
        policies: [],
        membership: null,
      });
      const violated = outcomes.find((o) => o.mode === 'ENFORCE' && o.result === 'VIOLATION');
      return Promise.resolve(
        violated === undefined ? { allowed: true } : { allowed: false, reasonKey: violated.rule },
      );
    },
    async hasRoleMapping(ctx, accountId, roleKey, at, tx) {
      const resolved = await authorization.roleMappings.resolveRoleMapping(ctx, roleKey, at, {
        tx,
        expandGroups: true,
      });
      return resolved.users.some((u) => u.accountId === accountId && u.active);
    },
  };
}

/** The ports of the procedure module as `main-api.ts` wires them. */
export function composeProcedurePorts(deps: {
  readonly compiler: ProcedureModuleDeps['compiler'];
  readonly authorization: Pick<ComposedAuthorization, 'roleMappings'>;
  /** IF-25 and IF-22 for `getProcedureVersionDiff`; without them it is unavailable. */
  readonly versions?: ProcedureModuleDeps['versions'];
  readonly diff?: ProcedureModuleDeps['diff'];
  /** Signs published releases; the worker publishes nothing, so it passes none. */
  readonly signer?: ProcedureModuleDeps['signer'];
}): ProcedureModuleDeps {
  return {
    ...(deps.compiler === undefined ? {} : { compiler: deps.compiler }),
    ...(deps.versions === undefined ? {} : { versions: deps.versions }),
    ...(deps.diff === undefined ? {} : { diff: deps.diff }),
    ...(deps.signer === undefined ? {} : { signer: deps.signer }),
    ledger: snapshotLedger,
    authorization: procedureAuthorization(deps.authorization),
    holds: noHolds,
  };
}
