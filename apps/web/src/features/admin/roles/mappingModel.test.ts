import { CreateRoleMappingPayload, UpdateRoleMappingPayload } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { fieldErrorsUnder } from '../../../app/state/fieldErrors.js';
import {
  EMPTY_CREATE_DRAFT,
  createErrors,
  createPayloadOf,
  createPermissions,
  editErrors,
  editedValues,
  inCatalogOrder,
  mappingFieldErrorMessage,
  mappingReference,
  toggledPermission,
  updatePatchOf,
} from './mappingModel.js';
import type { MappingValues } from './mappingModel.js';

const BASE: MappingValues = {
  name: 'Finance approvers',
  description: 'Approve supplier changes',
  purpose: 'APPROVAL',
  requiredPermissions: ['approval.decide'],
};

describe('role-mapping create draft (T17-019)', () => {
  it('takes the purpose defaults until the user chooses permissions (S03-DR-037)', () => {
    expect(createPermissions(EMPTY_CREATE_DRAFT)).toEqual(['approval.decide']);
    expect(createPermissions({ ...EMPTY_CREATE_DRAFT, purpose: 'TASK' })).toEqual([]);
    expect(createPermissions({ ...EMPTY_CREATE_DRAFT, requiredPermissions: [] })).toEqual([]);
  });

  it('sends trimmed values, leaves defaults to the server and matches the contract', () => {
    const payload = createPayloadOf({
      key: ' finance-approvers ',
      name: ' Finance approvers ',
      description: '  ',
      purpose: 'BOTH',
    });
    expect(payload).toStrictEqual({
      key: 'finance-approvers',
      name: 'Finance approvers',
      purpose: 'BOTH',
    });
    expect(CreateRoleMappingPayload.parse(payload)).toStrictEqual(payload);
    expect(
      createPayloadOf({
        ...EMPTY_CREATE_DRAFT,
        key: 'qa',
        name: 'QA',
        requiredPermissions: ['evidence.assess', 'approval.decide', 'approval.decide'],
      }).requiredPermissions,
    ).toEqual(['approval.decide', 'evidence.assess']);
  });

  it('checks the key form and a name before sending', () => {
    expect(createErrors(EMPTY_CREATE_DRAFT)).toStrictEqual({
      key: 'pos.validation.required',
      name: 'pos.validation.required',
    });
    // Case variants are refused, never folded (S03-DR-037).
    for (const key of ['Finance-Approvers', 'f', '1st-line', 'finance_approvers']) {
      expect(createErrors({ ...EMPTY_CREATE_DRAFT, key, name: 'x' })).toStrictEqual({
        key: 'pos.admin.mappings.key.invalid',
      });
    }
    expect(createErrors({ ...EMPTY_CREATE_DRAFT, key: 'qa-2', name: 'QA' })).toStrictEqual({});
  });
});

describe('role-mapping edits (T17-019)', () => {
  it('sends only changed fields', () => {
    expect(updatePatchOf(BASE, {})).toStrictEqual({});
    expect(updatePatchOf(BASE, { name: ' Finance approvers ' })).toStrictEqual({});
    expect(updatePatchOf(BASE, { name: 'Finance', description: '' })).toStrictEqual({
      name: 'Finance',
      description: '',
    });
  });

  it('resets permissions to the new purpose defaults unless the user chose them', () => {
    expect(editedValues(BASE, { purpose: 'TASK' }).requiredPermissions).toEqual([]);
    expect(updatePatchOf(BASE, { purpose: 'TASK' })).toStrictEqual({ purpose: 'TASK' });
    // A chosen list is sent with a purpose change, even when it equals the stored one.
    expect(
      updatePatchOf(BASE, { purpose: 'TASK', requiredPermissions: ['approval.decide'] }),
    ).toStrictEqual({ purpose: 'TASK', requiredPermissions: ['approval.decide'] });
  });

  it('sends a chosen list only when it differs from the stored one', () => {
    expect(updatePatchOf(BASE, { requiredPermissions: ['approval.decide'] })).toStrictEqual({});
    const patch = updatePatchOf(BASE, {
      requiredPermissions: toggledPermission(BASE.requiredPermissions, 'evidence.assess', true),
    });
    expect(patch).toStrictEqual({ requiredPermissions: ['approval.decide', 'evidence.assess'] });
    expect(UpdateRoleMappingPayload.parse({ key: 'finance', ...patch })).toBeDefined();
    expect(toggledPermission(['approval.decide'], 'approval.decide', false)).toEqual([]);
  });

  it('refuses a blank name', () => {
    expect(editErrors({ name: '  ' })).toStrictEqual({ name: 'pos.validation.required' });
    expect(editErrors({ description: '' })).toStrictEqual({});
  });
});

describe('role-mapping texts', () => {
  it('names the S03 custom field errors and falls back to the generic messages', () => {
    expect(mappingFieldErrorMessage('CUSTOM:KEY_TAKEN')).toBe('pos.admin.mappings.error.keyTaken');
    expect(mappingFieldErrorMessage('CUSTOM:GROUPS_ONLY')).toBe(
      'pos.admin.mappings.error.groupsOnly',
    );
    expect(mappingFieldErrorMessage('TOO_BIG')).toBe('pos.validation.tooBig');
    expect(mappingFieldErrorMessage('CUSTOM:SOMETHING_NEW')).toBe('pos.validation.custom');
    expect(mappingFieldErrorMessage('toString')).toBe('pos.validation.custom');
    expect(
      fieldErrorsUnder(
        [
          { path: 'payload.key', code: 'CUSTOM:KEY_ARCHIVED', message: 'x' },
          { path: 'payload.principal.id', code: 'CUSTOM:ACCOUNT_INACTIVE', message: 'x' },
        ],
        'payload.',
        mappingFieldErrorMessage,
      ),
    ).toStrictEqual({
      key: 'pos.admin.mappings.error.keyArchived',
      principal: 'pos.admin.mappings.error.inactive',
    });
  });

  it('refers to a mapping as procedures do, and orders permissions as the catalog', () => {
    expect(mappingReference('finance-approvers')).toBe('role-mapping:finance-approvers');
    expect(inCatalogOrder(['evidence.assess', 'tenant.admin'])).toEqual([
      'tenant.admin',
      'evidence.assess',
    ]);
  });
});
