/** A composition the deployment must not run; the process exits with EX_CONFIG. */
export class CompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompositionError';
  }
}
