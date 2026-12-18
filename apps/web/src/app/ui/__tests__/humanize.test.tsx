/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { render } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { humanizeKey, keyOverrideId, useHumanize } from '../humanize.js';

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

describe('humanizeKey', () => {
  it('writes camel, snake, kebab and screaming keys as a sentence', () => {
    expect(humanizeKey('independentQuality')).toBe('Independent quality');
    expect(humanizeKey('collectContainment')).toBe('Collect containment');
    expect(humanizeKey('collect_containment')).toBe('Collect containment');
    expect(humanizeKey('collect-containment')).toBe('Collect containment');
    expect(humanizeKey('ACCEPTANCE_PENDING')).toBe('Acceptance pending');
  });

  it('keeps acronyms and uses the last segment of a dotted key', () => {
    expect(humanizeKey('openNCRCount')).toBe('Open NCR count');
    expect(humanizeKey('manufacturing.scoped-supplier-qualification')).toBe(
      'Scoped supplier qualification',
    );
    expect(humanizeKey('qualityContext.applicableQualityRisk')).toBe('Applicable quality risk');
  });
});

function Words({ keys }: { keys: readonly string[] }): React.JSX.Element {
  const humanize = useHumanize();
  return (
    <ul>
      {keys.map((key) => (
        <li key={key}>{humanize(key)}</li>
      ))}
    </ul>
  );
}

describe('useHumanize', () => {
  it('prefers a pos.key.<key> rename from the catalog, then splits the key', async () => {
    expect(keyOverrideId('independentQuality')).toBe('pos.key.independentQuality');
    expect(keyOverrideId('collectContainment')).toBeUndefined();
    rendered = await render(
      <Words keys={['independentQuality', 'rules.applicableQualityRisk', 'collectContainment']} />,
    );
    expect([...rendered.container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Independent quality review',
      'Open quality risk on this scope',
      'Collect containment',
    ]);
  });
});
