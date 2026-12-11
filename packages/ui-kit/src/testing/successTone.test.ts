import { describe, expect, it } from 'vitest';
import { assertNoSuccessToneWhen, findSuccessToneElements } from './successTone.js';

function dom(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

describe('assertNoSuccessToneWhen', () => {
  it('passes when nothing renders the success tone', () => {
    const root = dom('<span data-pos-tone="warning">Restricted</span>');
    expect(() => {
      assertNoSuccessToneWhen('the qualification is restricted', root);
    }).not.toThrow();
  });

  it('names the condition and the offending text', () => {
    const root = dom('<p><span data-pos-tone="success"> Qualified </span></p>');
    expect(findSuccessToneElements(root)).toHaveLength(1);
    expect(() => {
      assertNoSuccessToneWhen('the qualification region failed', root);
    }).toThrow('Success tone rendered when the qualification region failed: Qualified');
  });
});
