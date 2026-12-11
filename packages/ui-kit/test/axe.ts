import axe from 'axe-core';

/**
 * axe-core run for component tests (S17-DR-061); use as
 * `expect(await axeViolations(container)).toEqual([])`. `color-contrast` needs layout that jsdom
 * lacks (tokens guarantee contrast, design §6.4) and `region` only applies to whole pages.
 */
export async function axeViolations(container: Element): Promise<string[]> {
  const results = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  return results.violations.map(
    (violation) =>
      `${violation.id} (${violation.impact ?? 'unknown'}): ${violation.nodes
        .map((node) => node.html)
        .join(' | ')}`,
  );
}
