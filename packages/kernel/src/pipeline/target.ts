import { AGGREGATE_NAME_PATTERN } from '@procedureos/contracts';
import type { ExpectedRevision } from '@procedureos/contracts';
import type { ResolvedResource } from './definition-checks.js';

/** The aggregate a command acts on, as audit rows and `CommandRejected` name it. */
export type CommandTarget = { readonly type: string; readonly id: string };

/** Longest aggregate ID an audit row stores. */
const MAX_TARGET_ID_LENGTH = 64;

const valid = (type: string, id: string): CommandTarget | undefined =>
  AGGREGATE_NAME_PATTERN.test(type) && id.length > 0 && id.length <= MAX_TARGET_ID_LENGTH
    ? { type, id }
    : undefined;

/**
 * The command's target (S02 design §5.5): its S8 resource unless that is the tenant (kind in
 * lower case, e.g. `procedure`), else the first `expected` aggregate; `undefined` when neither
 * names a storable aggregate.
 */
export function commandTarget(
  resource: ResolvedResource | undefined,
  expected: readonly ExpectedRevision[],
): CommandTarget | undefined {
  const ref = resource?.ref;
  const fromResource =
    ref === undefined || ref.kind === 'TENANT' ? undefined : valid(ref.kind.toLowerCase(), ref.id);
  if (fromResource !== undefined) return fromResource;
  const first = expected[0];
  return first === undefined ? undefined : valid(first.aggregate, first.id);
}
