import type { ProcedureVersionReader } from '@procedureos/contracts';
import type { AggregateLockRegistry, CommandRegistry, QueryRegistry } from '@procedureos/kernel';
import type { HoldQuery } from '../ports/hold-query.js';
import type { ArtifactSigner } from '../ports/artifact-signer.js';
import type { AuthorizationPort } from '../ports/authorization.js';
import type { CompilerPort, SemanticDiffPort } from '../ports/compiler.js';
import type { CoverageLedgerQuery } from '../ports/coverage-ledger.js';
import type { TemplateCatalog } from '../ports/templates.js';
import type { TenantPolicyDefaults } from '../ports/tenant-defaults.js';
import { PROCEDURE_LOCK } from './catalog.js';
import { DRAFT_LOCK } from './draft-support.js';
import { VERSION_LOCK } from './version-support.js';
import { publishProcedureVersionCommand } from './commands/publish-procedure-version.js';
import { recordProcedureReviewCommand } from './commands/record-procedure-review.js';
import { withdrawProcedureSubmissionCommand } from './commands/withdraw-procedure-submission.js';
import { submitProcedureForReviewCommand } from './commands/submit-procedure-for-review.js';
import { abandonProcedureDraftCommand } from './commands/abandon-procedure-draft.js';
import { createProcedureDraftCommand } from './commands/create-procedure-draft.js';
import { saveProcedureDraftCommand } from './commands/save-procedure-draft.js';
import { archiveProcedureCommand } from './commands/archive-procedure.js';
import { createProcedureCommand } from './commands/create-procedure.js';
import { updateProcedureMetadataCommand } from './commands/update-procedure-metadata.js';
import { getEligibleVersionPreviewQuery } from './queries/get-eligible-version-preview.js';
import { getProcedureDraftQuery } from './queries/get-procedure-draft.js';
import { getProcedureQuery } from './queries/get-procedure.js';
import { getProcedureVersionDiffQuery } from './queries/get-procedure-version-diff.js';
import { listProcedureDraftsQuery } from './queries/list-procedure-drafts.js';
import { listProcedureVersionsQuery } from './queries/list-procedure-versions.js';
import { listProcedureTemplatesQuery } from './queries/list-procedure-templates.js';
import { listProceduresQuery } from './queries/list-procedures.js';

export type ProcedureModuleDeps = {
  readonly defaults?: TenantPolicyDefaults;
  /** S06 (IF-21). Without it a submission is `DEPENDENCY_UNAVAILABLE`. */
  readonly compiler?: CompilerPort;
  /** S04 (IF-13). Without it a submission is `DEPENDENCY_UNAVAILABLE`. */
  readonly ledger?: CoverageLedgerQuery;
  /** S03 (IF-09): role lookups for `requiredReviewerRoleKeys`. */
  readonly authorization?: AuthorizationPort;
  /** Signs releases; without one, versions are `UNSIGNED_NO_KEY` in development only. */
  readonly signer?: ArtifactSigner;
  /** S14 (IF-30): operational holds at selection; none until delivered. */
  readonly holds?: HoldQuery;
  readonly templates?: TemplateCatalog;
  /** IF-25: stored IRs of published versions, for `getProcedureVersionDiff`. */
  readonly versions?: Pick<ProcedureVersionReader, 'getArtifact'>;
  /** IF-22 (S06): the semantic diff for `getProcedureVersionDiff`. */
  readonly diff?: SemanticDiffPort;
};

/** Registers the catalog commands and the `procedure` lock their `expected` names. */
export function registerProcedureCommands(
  registry: CommandRegistry,
  locks: AggregateLockRegistry,
  deps: ProcedureModuleDeps = {},
): CommandRegistry {
  locks.register(PROCEDURE_LOCK);
  locks.register(DRAFT_LOCK);
  locks.register(VERSION_LOCK);
  const defaults = deps.defaults === undefined ? {} : { defaults: deps.defaults };
  return registry
    .register(createProcedureCommand(defaults))
    .register(updateProcedureMetadataCommand(defaults))
    .register(archiveProcedureCommand())
    .register(createProcedureDraftCommand())
    .register(saveProcedureDraftCommand())
    .register(abandonProcedureDraftCommand())
    .register(
      submitProcedureForReviewCommand({
        compiler: deps.compiler,
        ledger: deps.ledger,
        defaults: deps.defaults,
      }),
    )
    .register(recordProcedureReviewCommand({ authorization: deps.authorization }))
    .register(withdrawProcedureSubmissionCommand())
    .register(
      publishProcedureVersionCommand({
        compiler: deps.compiler,
        ledger: deps.ledger,
        signer: deps.signer,
        authorization: deps.authorization,
      }),
    );
}

/** Registers the catalog queries. */
export function registerProcedureQueries(
  registry: QueryRegistry,
  deps: ProcedureModuleDeps = {},
): QueryRegistry {
  return registry
    .register(getProcedureQuery())
    .register(listProceduresQuery())
    .register(listProcedureVersionsQuery())
    .register(listProcedureDraftsQuery())
    .register(getProcedureDraftQuery())
    .register(
      getProcedureVersionDiffQuery({
        ...(deps.versions === undefined ? {} : { versions: deps.versions }),
        ...(deps.diff === undefined ? {} : { diff: deps.diff }),
      }),
    )
    .register(getEligibleVersionPreviewQuery(deps.holds === undefined ? {} : { holds: deps.holds }))
    .register(
      listProcedureTemplatesQuery(
        deps.templates === undefined ? {} : { templates: deps.templates },
      ),
    );
}
