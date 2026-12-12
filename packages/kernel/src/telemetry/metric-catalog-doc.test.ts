import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  METRIC_CATALOG_DOC_COMMAND,
  METRIC_CATALOG_DOC_PATH,
  metricCatalogMarkdown,
} from './metric-catalog-doc.js';
import { KERNEL_METRICS, counterMetric, enumLabel, registryLabel } from './metrics.js';

const docUrl = new URL(`../../../../${METRIC_CATALOG_DOC_PATH}`, import.meta.url);

describe('the generated metrics catalog doc (IF-47)', () => {
  it('matches KERNEL_METRICS', () => {
    const generated = metricCatalogMarkdown(KERNEL_METRICS);
    if (process.env['POS_UPDATE_METRICS_DOC'] === '1') {
      writeFileSync(docUrl, generated);
    }
    const committed = readFileSync(fileURLToPath(docUrl), 'utf8');
    expect(
      committed === generated,
      `${METRIC_CATALOG_DOC_PATH} is stale; run: ${METRIC_CATALOG_DOC_COMMAND}`,
    ).toBe(true);
  });

  it('lists every series once with its labels, and long value sets once', () => {
    const markdown = metricCatalogMarkdown({
      pos_demo_total: counterMetric({
        help: 'Demo.',
        labels: {
          command: registryLabel('command', ['unknown']),
          code: enumLabel(...Array.from({ length: 12 }, (_, i) => `CODE_${String(i)}`), ''),
          result: enumLabel('ok', 'error'),
        },
        source: 'a | b',
      }),
      pos_other_total: counterMetric({
        help: 'Other.',
        labels: {
          code: enumLabel(...Array.from({ length: 12 }, (_, i) => `CODE_${String(i)}`), ''),
        },
        source: 'c',
      }),
    });
    expect(markdown).toContain(
      '| `pos_demo_total` | counter | `command`: registry [command](#registry-command), plus `unknown`<br>`code`: one of 13 values, see [code](#code-values)<br>`result`: `ok`, `error` | a \\| b | emitted |',
    );
    expect(markdown.match(/^### code values$/gm)).toHaveLength(1);
    expect(markdown).toContain('`CODE_11`, `""`');
    expect(markdown.endsWith('\n')).toBe(true);
  });
});
