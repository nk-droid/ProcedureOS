import { DomainRejection } from '@procedureos/kernel';

/**
 * The version repository's translation of the immutability guard (S09-AC-014): the trigger of
 * migration 0021 raises SQLSTATE P0901 / `VERSION_IMMUTABLE`, which the kernel would report as
 * `INTERNAL_ERROR`. Writes to `procedure_versions` run through `guardVersionWrite` so a command
 * that reaches the guard answers `VERSION_IMMUTABLE` (409) and its transaction rolls back.
 */
export const VERSION_IMMUTABLE_SQLSTATE = 'P0901';

export const isVersionImmutable = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === VERSION_IMMUTABLE_SQLSTATE;

export async function guardVersionWrite<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isVersionImmutable(error)) {
      throw new DomainRejection('VERSION_IMMUTABLE', { reason: 'VERSION_IMMUTABLE' });
    }
    throw error;
  }
}
