import type { SodRuleKey } from '@procedureos/contracts';
import { createSodEngine } from '../engine.js';
import type { SodRule } from '../rule.js';
import { adminSelfGrantControlled } from './admin-self-grant-controlled.rule.js';
import { authorSelfPublish } from './author-self-publish.rule.js';
import { changeDispositionSelfReview } from './change-disposition-self-review.rule.js';
import { distinctApprovers } from './distinct-approvers.rule.js';
import { groupProxyWithoutGrant } from './group-proxy-without-grant.rule.js';
import { migrationSelfApproval } from './migration-self-approval.rule.js';
import { pendingFactsRule } from './pending-facts.rule.js';
import { performerSoleApprover } from './performer-sole-approver.rule.js';
import { requesterSelfApproval } from './requester-self-approval.rule.js';
import { waiverSelfDecision } from './waiver-self-decision.rule.js';

/** Every SoD rule (S03 design §5.4). */
export const SOD_RULES: Readonly<Record<SodRuleKey, SodRule>> = Object.freeze({
  REQUESTER_SELF_APPROVAL: requesterSelfApproval,
  PERFORMER_SOLE_APPROVER: performerSoleApprover,
  AUTHOR_SELF_PUBLISH: authorSelfPublish,
  GROUP_PROXY_WITHOUT_GRANT: groupProxyWithoutGrant,
  DISTINCT_APPROVERS: distinctApprovers,
  WAIVER_SELF_DECISION: waiverSelfDecision,
  MIGRATION_SELF_APPROVAL: migrationSelfApproval,
  CHANGE_DISPOSITION_SELF_REVIEW: changeDispositionSelfReview,
  ADMIN_SELF_GRANT_CONTROLLED: adminSelfGrantControlled,
  DESTRUCTIVE_ACTION_SELF_CONFIRM: pendingFactsRule('DESTRUCTIVE_ACTION_SELF_CONFIRM'),
});

/** The engine `authorize` uses. */
export const sodEngine = createSodEngine(SOD_RULES);
