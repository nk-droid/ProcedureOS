import { DomainRejection, fieldError } from '@procedureos/kernel';

/**
 * The procedure version lifecycle (S09 design §5.1, T09-011). The table below and the trigger
 * `procedure_fn.versions_guard()` in migration 0021 encode the same graph; the parity test
 * (`procedure-lifecycle-parity.test.ts`) checks all 49 ordered pairs against the database.
 */
export const VERSION_STATES = [
  'DRAFT',
  'IN_REVIEW',
  'APPROVED',
  'PUBLISHED',
  'SUPERSEDED',
  'SUSPENDED',
  'RETIRED',
] as const;
export type VersionState = (typeof VERSION_STATES)[number];

/** DRAFT (a returned candidate) and RETIRED have no way out (S09-AC-022). */
export const ALLOWED_TRANSITIONS: Readonly<Record<VersionState, readonly VersionState[]>> = {
  DRAFT: [],
  IN_REVIEW: ['APPROVED', 'DRAFT'],
  APPROVED: ['PUBLISHED', 'DRAFT'],
  PUBLISHED: ['SUPERSEDED', 'SUSPENDED', 'RETIRED'],
  SUSPENDED: ['PUBLISHED', 'RETIRED'],
  SUPERSEDED: ['RETIRED'],
  RETIRED: [],
};

export function canTransition(from: VersionState, to: VersionState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** The states a version can still leave; the others are terminal. */
export const isTerminal = (state: VersionState): boolean => ALLOWED_TRANSITIONS[state].length === 0;

/** States in which a version has been published at some point: its publication record is set. */
export const HAS_BEEN_PUBLISHED: readonly VersionState[] = [
  'PUBLISHED',
  'SUPERSEDED',
  'SUSPENDED',
  'RETIRED',
];

/** Refuses a move the lifecycle does not allow with `PRECONDITION_FAILED(INVALID_TRANSITION)`. */
export function assertTransition(from: VersionState, to: VersionState): void {
  if (canTransition(from, to)) return;
  throw new DomainRejection('PRECONDITION_FAILED', {
    fieldErrors: [fieldError(['state'], 'CUSTOM:INVALID_TRANSITION')],
    reason: `INVALID_TRANSITION:${from}->${to}`,
  });
}
