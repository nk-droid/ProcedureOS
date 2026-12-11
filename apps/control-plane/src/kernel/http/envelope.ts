import type { Ok } from '@procedureos/contracts';

export function ok<T>(result: T, correlationId: string): Ok<T> {
  return { ok: true, result, correlationId };
}
