import { scopeOf } from '../../src/expr/scope.js';
import {
  arrayOf,
  BOOLEAN,
  DATETIME,
  DECIMAL,
  DURATION,
  enumOf,
  INTEGER,
  objectOf,
  STRING,
  withNullable,
} from '../../src/expr/types.js';

/** A small scope covering every kind; `qualityContext` is a context fact (S06-AC-007). */
export const SCOPE = scopeOf({
  inputs: {
    kind: 'inputs',
    type: objectOf({
      amount: DECIMAL,
      count: INTEGER,
      maybeCount: withNullable(INTEGER, true),
      name: STRING,
      maybeName: withNullable(STRING, true),
      tags: arrayOf(STRING),
      amounts: arrayOf(DECIMAL),
      counts: arrayOf(INTEGER),
      kind: enumOf(['A', 'B']),
      when: DATETIME,
      wait: DURATION,
      flag: BOOLEAN,
      maybeFlag: withNullable(BOOLEAN, true),
    }),
  },
  qualityContext: {
    kind: 'fact',
    type: objectOf({
      scopeResolved: withNullable(BOOLEAN, true),
      sourceFindingIds: withNullable(arrayOf(STRING), true),
      state: enumOf(['known', 'unknown', 'stale', 'conflict']),
    }),
  },
  evaluationTime: { kind: 'evaluationTime', type: DATETIME },
});
