import { DomainRejection } from '@procedureos/kernel';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_TRANSITIONS,
  VERSION_STATES,
  assertTransition,
  canTransition,
  isTerminal,
} from './lifecycle.js';

const state = fc.constantFrom(...VERSION_STATES);

describe('lifecycle', () => {
  it('allows exactly the edges of design §5.1', () => {
    const edges = VERSION_STATES.flatMap((from) =>
      VERSION_STATES.filter((to) => canTransition(from, to)).map((to) => `${from}>${to}`),
    );
    expect(edges.sort()).toEqual(
      [
        'IN_REVIEW>APPROVED',
        'IN_REVIEW>DRAFT',
        'APPROVED>PUBLISHED',
        'APPROVED>DRAFT',
        'PUBLISHED>SUPERSEDED',
        'PUBLISHED>SUSPENDED',
        'PUBLISHED>RETIRED',
        'SUSPENDED>PUBLISHED',
        'SUSPENDED>RETIRED',
        'SUPERSEDED>RETIRED',
      ].sort(),
    );
  });

  it('never leaves RETIRED or DRAFT (S09-AC-022)', () => {
    fc.assert(
      fc.property(state, (to) => !canTransition('RETIRED', to) && !canTransition('DRAFT', to)),
    );
    expect(VERSION_STATES.filter(isTerminal)).toEqual(['DRAFT', 'RETIRED']);
  });

  it('rejects a disallowed pair with PRECONDITION_FAILED(INVALID_TRANSITION)', () => {
    fc.assert(
      fc.property(state, state, (from, to) => {
        const rejection = ((): DomainRejection | undefined => {
          try {
            assertTransition(from, to);
            return undefined;
          } catch (error) {
            return error instanceof DomainRejection ? error : undefined;
          }
        })();
        expect(rejection === undefined).toBe(canTransition(from, to));
        expect(rejection?.code ?? 'PRECONDITION_FAILED').toBe('PRECONDITION_FAILED');
        expect(rejection?.fieldErrors[0]?.code ?? 'CUSTOM:INVALID_TRANSITION').toBe(
          'CUSTOM:INVALID_TRANSITION',
        );
        expect(canTransition(from, to)).toBe(ALLOWED_TRANSITIONS[from].includes(to));
      }),
    );
  });

  it('has no self transitions and every non-terminal state reaches RETIRED or DRAFT', () => {
    for (const s of VERSION_STATES) expect(canTransition(s, s)).toBe(false);
    for (const s of VERSION_STATES.filter((x) => !isTerminal(x))) {
      const seen = new Set([s]);
      const queue = [s];
      while (queue.length > 0) {
        for (const next of ALLOWED_TRANSITIONS[queue.shift()!]) {
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      expect(seen.has('RETIRED') || seen.has('DRAFT')).toBe(true);
    }
  });
});
