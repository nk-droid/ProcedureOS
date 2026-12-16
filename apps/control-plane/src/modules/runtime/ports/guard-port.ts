import { KernelError, mapPgError } from '@procedureos/kernel';

/**
 * Classifies an error thrown by a port S10 calls inside its transaction (design §11 "Port
 * failures", requirements E7). Database and kernel errors keep their classification, so the command
 * bus still retries `40001`/`40P01` contention; anything else becomes `DEPENDENCY_UNAVAILABLE`
 * (retryable; the transaction rolls back and nothing commits).
 */
export function classifyPortError(port: string, method: string, error: unknown): unknown {
  if (error instanceof KernelError) return error;
  const mapped = mapPgError(error);
  if (mapped.sqlstate !== undefined || mapped.invariant !== undefined) return error;
  return new KernelError('DEPENDENCY_UNAVAILABLE', `port ${port}.${method} failed`, {
    cause: error,
  });
}

/**
 * Wraps every method of `impl` so a failure is classified by {@link classifyPortError}. Ports
 * report denials as results; a throw always means the dependency failed.
 */
export function guardPort<P extends object>(port: string, impl: P): P {
  return new Proxy(impl, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      return async (...args: unknown[]): Promise<unknown> => {
        try {
          return await method.apply(target, args);
        } catch (error) {
          throw classifyPortError(port, String(key), error);
        }
      };
    },
  });
}
