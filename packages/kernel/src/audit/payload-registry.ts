import { canonicalize } from '@procedureos/contracts';
import type { z } from 'zod';
import { KernelInvariantError } from '../errors/invariant.js';

/** Canonical payload size limit (S02-DR-071). */
export const AUDIT_PAYLOAD_MAX_BYTES = 8192;

const ACTION = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$/;

export type AuditPayloadRejection = 'UNREGISTERED' | 'INVALID' | 'TOO_LARGE';

export type AuditPayloadCheck =
  | { readonly ok: true; readonly schema: string; readonly payload: unknown }
  | { readonly ok: false; readonly reason: AuditPayloadRejection };

/**
 * Audit payload schemas by action (S02-DR-071, S02-DR-077). Each registration is a version,
 * `<action>@<n>`; payloads are validated against the latest one and stored as its parsed output.
 */
export class AuditPayloadRegistry {
  readonly #versions = new Map<string, z.ZodType[]>();

  /** Registers the next version for `action` and returns its key, e.g. `procedures.publish@1`. */
  register(action: string, schema: z.ZodType): string {
    if (action.length > 128 || !ACTION.test(action)) {
      throw new KernelInvariantError('audit.invalid_action', `invalid audit action: ${action}`);
    }
    const versions = this.#versions.get(action) ?? [];
    versions.push(schema);
    this.#versions.set(action, versions);
    return `${action}@${String(versions.length)}`;
  }

  /** Every registered key with its schema, for catalog cross-checks (S02-DR-077). */
  entries(): [string, z.ZodType][] {
    return [...this.#versions].flatMap(([action, versions]) =>
      versions.map((schema, i): [string, z.ZodType] => [`${action}@${String(i + 1)}`, schema]),
    );
  }

  check(action: string, payload: unknown): AuditPayloadCheck {
    const versions = this.#versions.get(action);
    const schema = versions?.at(-1);
    if (versions === undefined || schema === undefined)
      return { ok: false, reason: 'UNREGISTERED' };
    const parsed = schema.safeParse(payload);
    if (!parsed.success) return { ok: false, reason: 'INVALID' };
    const size = new TextEncoder().encode(canonicalize(parsed.data)).byteLength;
    if (size > AUDIT_PAYLOAD_MAX_BYTES) return { ok: false, reason: 'TOO_LARGE' };
    return { ok: true, schema: `${action}@${String(versions.length)}`, payload: parsed.data };
  }
}
