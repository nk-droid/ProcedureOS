import {
  DEFAULT_REQUIRED_PERMISSIONS,
  PERMISSION_KEYS,
  ROLE_MAPPING_KEY_PATTERN,
} from '@procedureos/contracts';
import type {
  CreateRoleMappingPayload,
  PermissionKey,
  RoleMappingPurpose,
  RoleMappingView,
  UpdateRoleMappingPayload,
} from '@procedureos/contracts';
import type { MessageId } from '../../../app/i18n/messages.js';
import { fieldErrorMessageId } from '../../../app/state/fieldErrors.js';

/*
 * The role-mapping forms' model (T17-019): create and edit drafts as the payloads S03 accepts.
 * Required permissions follow the server's rule (S03-DR-037): until the user chooses them, a new
 * mapping takes its purpose's defaults, and an edit that changes the purpose resets them to the new
 * purpose's defaults. Only edited fields are sent, so a field someone else changed meanwhile is
 * never overwritten with an old value.
 */

export const MAPPING_KEY_MAX_LENGTH = 64;
export const MAPPING_NAME_MAX_LENGTH = 80;
export const MAPPING_DESCRIPTION_MAX_LENGTH = 500;
/** `removeRoleMappingMember` reasons: 1–500 characters. */
export const MEMBER_REASON_MAX_LENGTH = 500;

export type MappingField = 'key' | 'name' | 'description' | 'purpose' | 'requiredPermissions';
export type MappingFieldMessages = Readonly<Partial<Record<MappingField, MessageId>>>;

/** How procedures refer to a mapping (S03-DR-037). */
export const mappingReference = (key: string): string => `role-mapping:${key}`;

/** The keys in catalog order, without duplicates. */
export function inCatalogOrder(keys: Iterable<PermissionKey>): readonly PermissionKey[] {
  const chosen = new Set(keys);
  return PERMISSION_KEYS.filter((key) => chosen.has(key));
}

function sameKeys(a: readonly PermissionKey[], b: readonly PermissionKey[]): boolean {
  const left = inCatalogOrder(a);
  const right = inCatalogOrder(b);
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/** Adds or removes one permission from a choice. */
export function toggledPermission(
  current: readonly PermissionKey[],
  key: PermissionKey,
  on: boolean,
): readonly PermissionKey[] {
  return inCatalogOrder(on ? [...current, key] : current.filter((entry) => entry !== key));
}

export type CreateDraft = {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly purpose: RoleMappingPurpose;
  /** The user's choice; absent while the purpose's defaults apply. */
  readonly requiredPermissions?: readonly PermissionKey[];
};

export const EMPTY_CREATE_DRAFT: CreateDraft = {
  key: '',
  name: '',
  description: '',
  purpose: 'APPROVAL',
};

/** The required permissions a new mapping will get. */
export function createPermissions(draft: CreateDraft): readonly PermissionKey[] {
  return draft.requiredPermissions ?? DEFAULT_REQUIRED_PERMISSIONS[draft.purpose];
}

/** What the form can tell before sending; the server checks everything again. */
export function createErrors(draft: CreateDraft): MappingFieldMessages {
  const key = draft.key.trim();
  return {
    ...(key === ''
      ? { key: 'pos.validation.required' }
      : ROLE_MAPPING_KEY_PATTERN.test(key)
        ? {}
        : { key: 'pos.admin.mappings.key.invalid' }),
    ...(draft.name.trim() === '' ? { name: 'pos.validation.required' } : {}),
  };
}

export function createPayloadOf(draft: CreateDraft): CreateRoleMappingPayload {
  const description = draft.description.trim();
  return {
    key: draft.key.trim(),
    name: draft.name.trim(),
    ...(description === '' ? {} : { description }),
    purpose: draft.purpose,
    ...(draft.requiredPermissions === undefined
      ? {}
      : { requiredPermissions: [...inCatalogOrder(draft.requiredPermissions)] }),
  };
}

export type MappingValues = {
  readonly name: string;
  readonly description: string;
  readonly purpose: RoleMappingPurpose;
  readonly requiredPermissions: readonly PermissionKey[];
};

/** The user's edits; `requiredPermissions` only once they chose permissions themselves. */
export type MappingEdits = Partial<MappingValues>;

export function valuesOf(mapping: RoleMappingView): MappingValues {
  return {
    name: mapping.name,
    description: mapping.description,
    purpose: mapping.purpose,
    requiredPermissions: mapping.requiredPermissions,
  };
}

/** The values the edit form shows. */
export function editedValues(base: MappingValues, edits: MappingEdits): MappingValues {
  const purpose = edits.purpose ?? base.purpose;
  return {
    name: edits.name ?? base.name,
    description: edits.description ?? base.description,
    purpose,
    requiredPermissions:
      edits.requiredPermissions ??
      (purpose === base.purpose ? base.requiredPermissions : DEFAULT_REQUIRED_PERMISSIONS[purpose]),
  };
}

/** The changed fields as an `updateRoleMapping` payload without its key. */
export function updatePatchOf(
  base: MappingValues,
  edits: MappingEdits,
): Omit<UpdateRoleMappingPayload, 'key'> {
  const name = edits.name?.trim();
  const description = edits.description?.trim();
  const purposeChanged = edits.purpose !== undefined && edits.purpose !== base.purpose;
  const chosen = edits.requiredPermissions;
  // After a purpose change an omitted list means that purpose's defaults, so a chosen list is
  // always sent; without one, only a list that differs from the stored one.
  const sendPermissions =
    chosen !== undefined && (purposeChanged || !sameKeys(chosen, base.requiredPermissions));
  return {
    ...(name !== undefined && name !== base.name ? { name } : {}),
    ...(description !== undefined && description !== base.description ? { description } : {}),
    ...(purposeChanged ? { purpose: edits.purpose } : {}),
    ...(sendPermissions ? { requiredPermissions: [...inCatalogOrder(chosen)] } : {}),
  };
}

export function editErrors(edits: MappingEdits): MappingFieldMessages {
  return edits.name?.trim() === '' ? { name: 'pos.validation.required' } : {};
}

/**
 * S03's `CUSTOM:*` field error codes of the mapping commands, named for the user; other codes
 * get the generic field messages.
 */
const MAPPING_FIELD_ERRORS: Readonly<Record<string, MessageId>> = {
  'CUSTOM:KEY_TAKEN': 'pos.admin.mappings.error.keyTaken',
  'CUSTOM:KEY_ARCHIVED': 'pos.admin.mappings.error.keyArchived',
  'CUSTOM:ROLE_MAPPING_ARCHIVED': 'pos.admin.mappings.error.archived',
  'CUSTOM:GROUPS_ONLY': 'pos.admin.mappings.error.groupsOnly',
  'CUSTOM:IN_THE_PAST': 'pos.admin.mappings.error.inThePast',
  'CUSTOM:NOT_AFTER_VALID_FROM': 'pos.admin.mappings.error.notAfterFrom',
  'CUSTOM:UNKNOWN_ACCOUNT': 'pos.admin.mappings.error.unknownAccount',
  'CUSTOM:ACCOUNT_NOT_ELIGIBLE': 'pos.admin.mappings.error.notEligible',
  'CUSTOM:ACCOUNT_INACTIVE': 'pos.admin.mappings.error.inactive',
};

export function mappingFieldErrorMessage(code: string): MessageId {
  return Object.hasOwn(MAPPING_FIELD_ERRORS, code)
    ? (MAPPING_FIELD_ERRORS[code] ?? fieldErrorMessageId(code))
    : fieldErrorMessageId(code);
}
