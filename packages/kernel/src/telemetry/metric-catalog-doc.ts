import {
  LABEL_REGISTRIES,
  LABEL_REGISTRY_SOURCES,
  MAX_LABEL_VALUES,
  OTHER_LABEL_VALUE,
} from './metrics.js';
import type { LabelBound, MetricCatalog, MetricSpec } from './metrics.js';

/** Where the generated catalog doc lives, from the repository root. */
export const METRIC_CATALOG_DOC_PATH = 'docs/operations/metrics-catalog.md';

/** The command that rewrites the doc; the staleness test names it when the doc is out of date. */
export const METRIC_CATALOG_DOC_COMMAND =
  'POS_UPDATE_METRICS_DOC=1 pnpm --filter @procedureos/kernel exec vitest run src/telemetry/metric-catalog-doc.test.ts';

/** Enum label sets longer than this are listed once, under "Label value sets". */
const INLINE_VALUES = 10;

const code = (text: string): string => `\`${text}\``;
const value = (text: string): string => (text === '' ? '`""`' : code(text));
const cell = (text: string): string => text.replaceAll('|', '\\|');

type ValueSet = { readonly name: string; readonly values: readonly string[] };

/** One shared entry per distinct long enum, named after the first label using it. */
function longValueSets(catalog: MetricCatalog): Map<string, ValueSet> {
  const sets = new Map<string, ValueSet>();
  const names = new Set<string>();
  for (const spec of Object.values(catalog)) {
    for (const [label, bound] of Object.entries(spec.labels)) {
      if (bound.kind !== 'enum' || bound.values.length <= INLINE_VALUES) continue;
      const key = bound.values.join('\u0000');
      if (sets.has(key)) continue;
      let name = label;
      for (let n = 2; names.has(name); n += 1) name = `${label}-${String(n)}`;
      names.add(name);
      sets.set(key, { name, values: bound.values });
    }
  }
  return sets;
}

function describeBound(bound: LabelBound, sets: Map<string, ValueSet>): string {
  switch (bound.kind) {
    case 'enum': {
      const shared = sets.get(bound.values.join('\u0000'));
      if (shared !== undefined) {
        return `one of ${String(bound.values.length)} values, see [${shared.name}](#${shared.name}-values)`;
      }
      return bound.values.map(value).join(', ');
    }
    case 'registry': {
      const extra = bound.extra ?? [];
      const plus = extra.length === 0 ? '' : `, plus ${extra.map(value).join(', ')}`;
      return `registry [${bound.registry}](#registry-${bound.registry})${plus}`;
    }
    case 'capped':
      return `matching ${code(bound.pattern.source)}, at most ${String(bound.maxValues)} values`;
  }
}

function describeLabels(spec: MetricSpec, sets: Map<string, ValueSet>): string {
  const labels = Object.entries(spec.labels);
  if (labels.length === 0) return 'none';
  return labels.map(([name, bound]) => `${code(name)}: ${describeBound(bound, sets)}`).join('<br>');
}

/**
 * The catalog as Markdown, for S22's dashboards and alerts (IF-47) and for operators. Pure and
 * deterministic: the doc is regenerated from {@link KERNEL_METRICS} and checked for staleness.
 */
export function metricCatalogMarkdown(catalog: MetricCatalog): string {
  const sets = longValueSets(catalog);
  const lines: string[] = [
    `<!-- Generated from KERNEL_METRICS in packages/kernel/src/telemetry/metrics.ts. Do not edit; run: ${METRIC_CATALOG_DOC_COMMAND} -->`,
    '',
    '# Kernel metrics catalog',
    '',
    'The S02 metrics catalog (design §8.2, S02-DR-124), handed to S22 for dashboards and alerts (IF-47). ' +
      'Import `KERNEL_METRICS` from `@procedureos/kernel` for the typed form.',
    '',
    `Every label set is finite. A value outside its label's set is recorded as ${value(OTHER_LABEL_VALUE)}, ` +
      'so a caller cannot add series. No label names a tenant, account or other identifier, and the ' +
      'process refuses to start if one does. `""` marks a series with no code or stage, such as a success.',
    '',
    'Status `pending` means the series is declared, so dashboards and the label guard see it, but ' +
      'what records it belongs to a later task.',
    '',
    '## Series',
    '',
    '| Series | Type | Labels | Recorded by | Status |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const [name, spec] of Object.entries(catalog)) {
    lines.push(
      `| ${code(name)} | ${spec.type} | ${cell(describeLabels(spec, sets))} | ${cell(spec.source)} | ${spec.status} |`,
    );
  }
  lines.push('', '## Help and buckets', '');
  for (const [name, spec] of Object.entries(catalog)) {
    const buckets =
      spec.type === 'histogram'
        ? ` Buckets (upper bounds): ${spec.buckets.map(String).join(', ')}.`
        : '';
    lines.push(`- ${code(name)}: ${spec.help}${buckets}`);
  }
  lines.push(
    '',
    '## Label registries',
    '',
    `Registry labels take their values from a registry the process seals at startup, at most ${String(MAX_LABEL_VALUES)} each.`,
    '',
  );
  for (const registry of LABEL_REGISTRIES) {
    lines.push(`### Registry ${registry}`, '', `${LABEL_REGISTRY_SOURCES[registry]}.`, '');
  }
  if (sets.size > 0) {
    lines.push('## Label value sets', '');
    for (const set of sets.values()) {
      lines.push(`### ${set.name} values`, '', set.values.map(value).join(', '), '');
    }
  }
  // One newline at the end, however the last section ended.
  while (lines.at(-1) === '') lines.pop();
  lines.push('');
  return lines.join('\n');
}
