import type { QualificationPolicyEngine } from '@procedureos/contracts';
import { publicationCheck } from './authority/authority-model.js';
import { checkDisposition } from './disposition/check-disposition.js';
import { decisionView } from './disposition/decision-view.js';
import { readProcedurePolicy } from './disposition/policy-model.js';
import { revalidate } from './gateway/revalidate.js';
import { identityComplete, scopeIdentity } from './scope/scope-identity.js';

/**
 * The manufacturing qualification semantics (D-24): pure, deterministic, wired into the core
 * `qualification` module by the composition root only.
 */
export const manufacturingQualificationEngine: QualificationPolicyEngine = {
  key: 'industry/manufacturing',
  version: '1.0.0',
  readProcedure: readProcedurePolicy,
  decisionView,
  scopeIdentity,
  identityComplete,
  checkDisposition,
  revalidate,
  publicationCheck,
};
