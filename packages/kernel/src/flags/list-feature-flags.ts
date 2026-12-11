import { FeatureFlagView, ListFeatureFlagsParams } from '@procedureos/contracts';
import type { FeatureFlagView as View, Instant } from '@procedureos/contracts';
import { defineQuery } from '../query/define-query.js';
import type { FlagDefinition, FlagRegistry } from './define-flag.js';
import { evaluateFlag, flagRowsOf } from './evaluator.js';
import type { FlagRows } from './evaluator.js';
import { readFlags } from './store.js';

function view(definition: FlagDefinition, rows: FlagRows, now: Instant): View {
  const { value, source } = evaluateFlag(definition, rows, now);
  const override = rows.tenant;
  return {
    key: definition.key,
    type: definition.type,
    effective: value,
    source,
    ...(override === null ? {} : { flagId: override.id, revision: override.revision }),
    owner: definition.owner,
    description: definition.description,
    ...(definition.expiresAt === undefined ? {} : { expiresAt: definition.expiresAt }),
    ...(definition.type === 'variant' ? { variants: [...definition.variants] } : {}),
  };
}

/**
 * `listFeatureFlags` (S02 design §4.4): every defined flag with the value the caller's tenant sees
 * now, where it comes from, and the tenant's override (`flagId`, `revision`) to name in
 * `setFeatureFlag`'s `expected`. Read straight from the database, not the flag cache, so the
 * revisions are current. Ordered and paged by key.
 */
export function listFeatureFlagsQuery(flags: Pick<FlagRegistry, 'list'>) {
  return defineQuery({
    name: 'listFeatureFlags',
    params: ListFeatureFlagsParams,
    kind: 'LIST',
    result: FeatureFlagView,
    permission: 'tenant.settings.manage',
    allowedPrincipals: ['USER'],
    // The key is the identity of a flag: it is the `id` of the keyset.
    sort: { keys: [], direction: 'asc' },
    cursorKey: (item) => [item.key],

    async handler({ tx, now }, { prefix }, page) {
      const after = page.after?.[0];
      const definitions = flags
        .list()
        .filter(
          ({ key }) =>
            (prefix === undefined || key.startsWith(prefix)) &&
            (typeof after !== 'string' || key > after),
        )
        .slice(0, page.fetch);
      const stored = await readFlags(
        tx,
        definitions.map(({ key }) => key),
      );
      return definitions.map((definition) =>
        view(definition, flagRowsOf(stored, definition.key), now),
      );
    },
  });
}
