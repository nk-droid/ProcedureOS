import type { PrefixedId, ReleaseManifest, Tx } from '@procedureos/contracts';
import { KernelError } from '@procedureos/kernel';
import { adaptIr } from '@procedureos/runtime-core';
import type { RuntimeIr } from '@procedureos/runtime-core';

/** The raw IR as published, for the fields the runtime view leaves out (labels, assignment). */
export type RawIrNode = Readonly<Record<string, unknown>> & { readonly id: string };

export type PinnedIr = {
  readonly ir: RuntimeIr;
  /** From the release manifest: the procedure and the version label the run pins. */
  readonly procedureId: ReleaseManifest['procedureId'];
  readonly semver: string;
  readonly rawNodes: ReadonlyMap<string, RawIrNode>;
  /** Where each node comes in the procedure, from `graph.topologicalOrder`. */
  readonly nodeOrder: ReadonlyMap<string, number>;
  /** `procedure.displayName`, when the IR names one. */
  readonly displayName: string;
};

/**
 * The pinned version's IR and its hash, read in the caller's tenant transaction (IF-25
 * `getArtifact`). Runtime-owned and context-free: S11's `markStepBlocked` / `clearStepBlock` hooks
 * reach the runtime without a principal, and the tenant comes from the transaction.
 */
export type IrSource = {
  getArtifact(
    tx: Tx,
    versionId: PrefixedId<'pv'>,
  ): Promise<{
    readonly manifest: Pick<ReleaseManifest, 'procedureId' | 'semver'>;
    readonly ir: unknown;
    readonly artifactHash: string;
  }>;
};

/**
 * The hash-verified IR cache (T10-019, S10-DR-004): one adapted IR per artifact hash, least
 * recently used first out. A loaded artifact whose hash is not the pinned one, or whose IR does
 * not adapt, is `DEPENDENCY_UNAVAILABLE` and never cached: the run stays pinned to its hash.
 */
export class RuntimeIrCache {
  readonly #source: IrSource;
  readonly #capacity: number;
  readonly #entries = new Map<string, PinnedIr>();

  constructor(source: IrSource, capacity = 64) {
    this.#source = source;
    this.#capacity = capacity;
  }

  async load(tx: Tx, versionId: PrefixedId<'pv'>, artifactHash: string): Promise<PinnedIr> {
    const hit = this.#entries.get(artifactHash);
    if (hit !== undefined) {
      this.#entries.delete(artifactHash);
      this.#entries.set(artifactHash, hit);
      return hit;
    }
    const artifact = await this.#source.getArtifact(tx, versionId);
    if (artifact.artifactHash !== artifactHash) {
      throw new KernelError('DEPENDENCY_UNAVAILABLE', `artifact of ${versionId} changed hash`);
    }
    const adapted = adaptIr(artifact.ir, artifactHash as RuntimeIr['artifactHash']);
    if (!adapted.ok) {
      throw new KernelError('DEPENDENCY_UNAVAILABLE', `IR of ${versionId} does not adapt`);
    }
    const raw = artifact.ir as {
      nodes?: unknown;
      graph?: { topologicalOrder?: unknown };
      procedure?: { name?: unknown; key?: unknown };
    };
    const nodes = Array.isArray(raw.nodes) ? (raw.nodes as RawIrNode[]) : [];
    const order = raw.graph?.topologicalOrder;
    const name = raw.procedure?.name ?? raw.procedure?.key;
    const pinned: PinnedIr = {
      ir: adapted.ir,
      procedureId: artifact.manifest.procedureId,
      semver: artifact.manifest.semver,
      rawNodes: new Map(nodes.map((n) => [n.id, n])),
      nodeOrder: new Map(
        (Array.isArray(order) ? (order as string[]) : []).map((id, position) => [id, position]),
      ),
      displayName: typeof name === 'string' ? name : adapted.ir.procedureKey,
    };
    this.#entries.set(artifactHash, pinned);
    while (this.#entries.size > this.#capacity) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    return pinned;
  }
}
