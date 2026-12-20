/**
 * Module `evidence` public service interface (S00 §6). Owner: S12.
 * Other modules may import ONLY this file (R-DEP-01).
 */
import type { CommandRegistry, QueryRegistry } from '@procedureos/kernel';
import { recordEvidenceAssessmentCommand } from './commands/record-evidence-assessment.js';
import type { RecordEvidenceAssessmentDeps } from './commands/record-evidence-assessment.js';
import { requestEvidenceVerificationCommand } from './commands/request-evidence-verification.js';
import { submitEvidenceCommand } from './commands/submit-evidence.js';
import { evidenceQueries } from './queries/index.js';
import type { EvidenceQueryDeps } from './queries/index.js';
import type {
  EvidenceContractSource,
  EvidenceRunReader,
  EvidenceVerifierRegistry,
} from './ports/index.js';
import type { EvidenceRepository } from './repo/evidence.repo.js';
import type { HoldQuery } from '@procedureos/contracts';

export { EvidenceGateAdapter } from './gate/evidence-gate.adapter.js';
export { EvidenceRepository } from './repo/evidence.repo.js';
export { fromPackageContract, fromPdlContract } from './domain/contract-model.js';
export type { PackageEvidenceContract, PdlEvidenceContract } from './domain/contract-model.js';
export type {
  EvidenceAuthorization,
  EvidenceContractSource,
  EvidenceRunReader,
  EvidenceRunObligations,
  EvidenceRunView,
  EvidenceVerifierRegistry,
} from './ports/index.js';

export type EvidenceModuleDeps = {
  readonly repo: EvidenceRepository;
  /** Adapted from the runtime's repositories by the composition root. */
  readonly runs: EvidenceRunReader;
  readonly holds?: HoldQuery;
  readonly contracts?: EvidenceContractSource;
  readonly verifiers?: EvidenceVerifierRegistry;
  readonly authorization?: RecordEvidenceAssessmentDeps['authorization'];
  readonly now?: EvidenceQueryDeps['now'];
};

/** Registers `submitEvidence`, `recordEvidenceAssessment` and `requestEvidenceVerification`. */
export function registerEvidenceCommands(
  registry: CommandRegistry,
  deps: EvidenceModuleDeps,
): CommandRegistry {
  const { repo, runs } = deps;
  return registry
    .register(
      submitEvidenceCommand({
        repo,
        runs,
        ...(deps.holds === undefined ? {} : { holds: deps.holds }),
        ...(deps.contracts === undefined ? {} : { contracts: deps.contracts }),
      }),
    )
    .register(
      recordEvidenceAssessmentCommand({
        repo,
        runs,
        ...(deps.authorization === undefined ? {} : { authorization: deps.authorization }),
      }),
    )
    .register(
      requestEvidenceVerificationCommand({
        repo,
        runs,
        ...(deps.verifiers === undefined ? {} : { verifiers: deps.verifiers }),
      }),
    );
}

/** Registers `getRequiredEvidence`, `getEvidence`, `listEvidence` and `getEvidenceContract`. */
export function registerEvidenceQueries(
  registry: QueryRegistry,
  deps: EvidenceModuleDeps,
): QueryRegistry {
  let next = registry;
  for (const query of evidenceQueries({
    repo: deps.repo,
    runs: deps.runs,
    ...(deps.contracts === undefined ? {} : { contracts: deps.contracts }),
    ...(deps.authorization === undefined ? {} : { authorization: deps.authorization }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  })) {
    next = next.register(query);
  }
  return next;
}
