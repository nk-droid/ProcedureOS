import { canonicalize } from '@procedureos/contracts';
import type { Instant, Ok, Sha256, TrustedContext, Tx } from '@procedureos/contracts';
import { txClient, txTenant } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import type { IdempotencyRetention } from '../pipeline/define-command.js';
import { principalKey } from './principal-key.js';

/** Largest stored response, as canonical JSON bytes (S02-DR-044). */
export const MAX_IDEMPOTENT_RESPONSE_BYTES = 65_536;

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export type IdempotencyClaim = {
  readonly command: string;
  readonly idempotencyKey: string;
  readonly requestHash: Sha256;
  /** The client `commandId` of this attempt; stored for the attempt that commits. */
  readonly commandId: string;
  readonly retention: IdempotencyRetention;
  /** `created_at`, from the kernel clock; P7D rows expire 7 days later (S02-DR-045). */
  readonly now: Instant;
};

export type StoredResponse = {
  readonly status: 200 | 202;
  /** The original `Ok` envelope, with the original `correlationId`. */
  readonly body: Ok<unknown>;
};

export type ClaimOutcome =
  /** A placeholder is held; complete it before commit or roll back (S02-DR-043). */
  | { readonly kind: 'CLAIMED' }
  /** A committed success with the same request: roll back and replay it (S02-DR-042). */
  | { readonly kind: 'REPLAY'; readonly response: StoredResponse }
  /** A committed success with a different request → `IDEMPOTENCY_KEY_REUSED`. */
  | { readonly kind: 'REUSED' };

type StoredRow = {
  request_hash: string;
  response_status: number | null;
  response_body: Ok<unknown> | null;
};

const SCOPE = 'tenant_id = $1 AND principal_key = $2 AND command = $3 AND idempotency_key = $4';

const INSERT = `INSERT INTO kernel.idempotency_records
  (tenant_id, principal_key, command, idempotency_key, request_hash, command_id, retention,
   correlation_id, created_at, expires_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  ON CONFLICT DO NOTHING`;

const SELECT = `SELECT request_hash, response_status, response_body
  FROM kernel.idempotency_records WHERE ${SCOPE}`;

const COMPLETE = `UPDATE kernel.idempotency_records
  SET response_status = $5, response_body = $6::jsonb, response_bytes = $7
  WHERE ${SCOPE}`;

function scopeOf(
  tx: Tx,
  ctx: TrustedContext,
  command: string,
  idempotencyKey: string,
): [string, string, string, string] {
  return [txTenant(tx), principalKey(ctx.principal), command, idempotencyKey];
}

/**
 * S10 insert-first claim (S02 design §5.4) in `kernel.idempotency_records`, scoped by the
 * transaction's tenant and the caller's principal key. The insert blocks on an in-flight duplicate
 * until it ends: a commit yields `REPLAY`/`REUSED`, a rollback lets this claim through (E-04).
 * Under `SERIALIZABLE`, a duplicate committed after the snapshot fails with `40001`, and the retry
 * sees it. Expiry is enforced by the hourly purge: a P7D row not yet purged still replays.
 */
export async function claimIdempotency(
  tx: Tx,
  ctx: TrustedContext,
  claim: IdempotencyClaim,
): Promise<ClaimOutcome> {
  const scope = scopeOf(tx, ctx, claim.command, claim.idempotencyKey);
  const expiresAt =
    claim.retention === 'P7D' ? new Date(Date.parse(claim.now) + RETENTION_MS).toISOString() : null;
  const client = txClient(tx);
  const inserted = await client.query(INSERT, [
    ...scope,
    claim.requestHash,
    claim.commandId,
    claim.retention,
    ctx.correlationId,
    claim.now,
    expiresAt,
  ]);
  if (inserted.rowCount === 1) return { kind: 'CLAIMED' };

  const { rows } = await client.query<StoredRow>(SELECT, scope);
  const row = rows[0];
  if (row === undefined) {
    // Purged between the conflict and the read.
    throw new KernelInvariantError('idempotency.vanished', 'idempotency record vanished');
  }
  if (row.response_status === null || row.response_body === null) {
    throw new KernelInvariantError('idempotency.incomplete', 'committed placeholder');
  }
  if (row.request_hash !== claim.requestHash) return { kind: 'REUSED' };
  return {
    kind: 'REPLAY',
    response: { status: row.response_status === 202 ? 202 : 200, body: row.response_body },
  };
}

/** S13: stores the response of a claimed command; must run in the claiming transaction. */
export async function completeIdempotency(
  tx: Tx,
  ctx: TrustedContext,
  command: string,
  idempotencyKey: string,
  response: StoredResponse,
): Promise<void> {
  const body = canonicalize(response.body);
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes > MAX_IDEMPOTENT_RESPONSE_BYTES) {
    throw new KernelInvariantError(
      'idempotency.response_too_large',
      `${command} response is ${String(bytes)} bytes; the limit is ${String(MAX_IDEMPOTENT_RESPONSE_BYTES)}`,
    );
  }
  const result = await txClient(tx).query(COMPLETE, [
    ...scopeOf(tx, ctx, command, idempotencyKey),
    response.status,
    body,
    bytes,
  ]);
  if (result.rowCount !== 1) {
    throw new KernelInvariantError('idempotency.not_claimed', `${command} was not claimed`);
  }
}
