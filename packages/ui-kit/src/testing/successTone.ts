/** Elements rendering the success (green) tone carry this attribute (see `ToneBadge`). */
export const SUCCESS_TONE_SELECTOR = '[data-pos-tone="success"]';

export function findSuccessToneElements(root: ParentNode): Element[] {
  return Array.from(root.querySelectorAll(SUCCESS_TONE_SELECTOR));
}

/**
 * DOM assertion shared by component and e2e tests (T17-010, S17-AC-008/009): throws when any
 * success-toned element is rendered under `root`. `condition` names the situation in the error,
 * e.g. `assertNoSuccessToneWhen('the qualification region failed', container)`. Playwright
 * suites can use `SUCCESS_TONE_SELECTOR` directly with `page.locator`.
 */
export function assertNoSuccessToneWhen(condition: string, root: ParentNode): void {
  const found = findSuccessToneElements(root);
  if (found.length > 0) {
    const texts = found.map((element) => element.textContent.trim()).join('; ');
    throw new Error(`Success tone rendered when ${condition}: ${texts}`);
  }
}
