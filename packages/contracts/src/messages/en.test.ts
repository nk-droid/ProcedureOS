import { describe, expect, it } from 'vitest';
import { ERROR_CATALOG, ERROR_CODES } from '../errors.js';
import { MESSAGES_EN, isMessageKey } from './en.js';

describe('MESSAGES_EN', () => {
  it('has a default text for every catalog message key', () => {
    for (const code of ERROR_CODES) {
      expect(isMessageKey(ERROR_CATALOG[code].messageKey)).toBe(true);
    }
  });

  it('uses static, complete sentences', () => {
    for (const [key, text] of Object.entries(MESSAGES_EN)) {
      expect(key).toMatch(/^pos\.[a-z]+\.[a-z][a-zA-Z]*$/);
      expect(text).toMatch(/^[A-Z].*\.$/);
      expect(text).not.toMatch(/[{}<>]/);
    }
  });

  it('does not treat unknown or inherited keys as message keys', () => {
    expect(isMessageKey('pos.error.nope')).toBe(false);
    expect(isMessageKey('toString')).toBe(false);
  });
});

describe('pos.authz messages (S03-DR-050, IAM-009)', () => {
  const authz = Object.fromEntries(
    Object.entries(MESSAGES_EN).filter(([key]) => key.startsWith('pos.authz.')),
  );

  it('have no placeholders or interpolation', () => {
    for (const text of Object.values(authz)) {
      // ICU/FormatJS arguments, printf, template literals, HTML.
      expect(text).not.toMatch(/[{}<>%$`#|]/);
    }
    expect(authz).toMatchInlineSnapshot(`
      {
        "pos.authz.agentControlledAction": "Assistants cannot make controlled decisions for you.",
        "pos.authz.agentControlledActionRemediation": "Make this decision yourself, or ask someone with the role shown.",
        "pos.authz.constraintNotMet": "Your role allows this action only on items you own, take part in or are assigned to.",
        "pos.authz.constraintNotMetRemediation": "Ask someone with the role shown to do this.",
        "pos.authz.continuationInvalid": "This automated step is not backed by a valid earlier decision.",
        "pos.authz.continuationInvalidRemediation": "Ask someone with the role shown to make the decision again.",
        "pos.authz.delegationExpired": "The delegation you are acting under has expired.",
        "pos.authz.delegationExpiredRemediation": "Ask for a new delegation, or ask someone with the role shown to do this.",
        "pos.authz.delegationOutOfScope": "The delegation you are acting under does not cover this action.",
        "pos.authz.delegationOutOfScopeRemediation": "Ask for a delegation that covers this action, or ask someone with the role shown.",
        "pos.authz.delegationRevoked": "The delegation you are acting under was revoked.",
        "pos.authz.delegationRevokedRemediation": "Ask for a new delegation, or ask someone with the role shown to do this.",
        "pos.authz.delegatorLacksPermission": "The person who delegated this action to you can no longer do it themselves.",
        "pos.authz.delegatorLacksPermissionRemediation": "Ask someone with the role shown to do this.",
        "pos.authz.denied": "You do not have permission to do this.",
        "pos.authz.deniedRemediation": "Ask someone with the role shown, or an administrator, for help.",
        "pos.authz.noGrant": "None of your roles allows this action.",
        "pos.authz.noGrantRemediation": "Ask someone with the role shown to do this, or ask an administrator for that role.",
        "pos.authz.notInRoleMapping": "This action is reserved for the people mapped to the role this item requires.",
        "pos.authz.notInRoleMappingRemediation": "Ask someone with the role shown to do this, or ask an administrator to add you to it.",
        "pos.authz.principalInactive": "Your account is not active in this organization.",
        "pos.authz.principalInactiveRemediation": "Ask an administrator to restore your access.",
        "pos.authz.principalTypeNotPermitted": "This kind of caller cannot perform this action.",
        "pos.authz.principalTypeNotPermittedRemediation": "Ask a person with the role shown to do this.",
        "pos.authz.roleMappingUnmapped": "The role this item requires is not set up yet.",
        "pos.authz.roleMappingUnmappedRemediation": "Ask an administrator to set up the required role.",
        "pos.authz.sodAdminSelfGrantControlled": "You cannot give yourself a role that makes controlled decisions.",
        "pos.authz.sodAdminSelfGrantControlledRemediation": "Ask another administrator to make this change.",
        "pos.authz.sodAuthorSelfPublish": "You authored this version, so it needs an independent review first.",
        "pos.authz.sodAuthorSelfPublishRemediation": "Ask another person with the role shown to review it.",
        "pos.authz.sodChangeDispositionSelfReview": "You classified this change, so another person must record its disposition.",
        "pos.authz.sodChangeDispositionSelfReviewRemediation": "Ask another person with the role shown to record it.",
        "pos.authz.sodDestructiveActionSelfConfirm": "You requested this action, so another person must confirm it.",
        "pos.authz.sodDestructiveActionSelfConfirmRemediation": "Ask another person with the role shown to confirm it.",
        "pos.authz.sodDistinctApprovers": "You already decided a related approval, and these approvals need different people.",
        "pos.authz.sodDistinctApproversRemediation": "Ask another person with the role shown to decide.",
        "pos.authz.sodGroupProxyWithoutGrant": "Your group membership does not give you the right to make this decision.",
        "pos.authz.sodGroupProxyWithoutGrantRemediation": "Ask a member with decision rights to decide, or ask an administrator.",
        "pos.authz.sodMigrationSelfApproval": "You planned this migration, so another person must approve it.",
        "pos.authz.sodMigrationSelfApprovalRemediation": "Ask another person with the role shown to approve it.",
        "pos.authz.sodPerformerSoleApprover": "You performed work this approval covers, so you cannot be its only approver.",
        "pos.authz.sodPerformerSoleApproverRemediation": "Ask another person with the role shown to approve it.",
        "pos.authz.sodRequesterSelfApproval": "You requested or started this work, so you cannot approve it.",
        "pos.authz.sodRequesterSelfApprovalRemediation": "Ask another person with the role shown to decide.",
        "pos.authz.sodWaiverSelfDecision": "You requested this waiver or raised its deviation, so you cannot decide it.",
        "pos.authz.sodWaiverSelfDecisionRemediation": "Ask another person with the role shown to decide.",
        "pos.authz.tenantNotActive": "Access to ProcedureOS is not active for your organization.",
        "pos.authz.tenantNotActiveRemediation": "Ask an administrator of your organization for help.",
      }
    `);
  });

  it('pair every denial text with a remediation text', () => {
    const keys = Object.keys(authz);
    const texts = keys.filter((key) => !key.endsWith('Remediation'));
    expect(keys.filter((key) => key.endsWith('Remediation')).sort()).toEqual(
      texts.map((key) => `${key}Remediation`).sort(),
    );
  });
});
