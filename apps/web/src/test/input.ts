import { act } from 'react';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/**
 * Sets a form control's value the way a user edit does, so React's controlled inputs see it: the
 * native value setter (React tracks the instance property), then `input` and `change` events.
 */
export async function setFieldValue(field: Field, value: string): Promise<void> {
  await act(async () => {
    Reflect.set(Object.getPrototypeOf(field) as object, 'value', value, field);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
}

/** The element matching `selector`; fails the test when there is none. */
export function find(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`No element matches ${selector}`);
  return element;
}

/** The form control matching `selector`; fails the test when there is none. */
export function findField(root: ParentNode, selector: string): Field {
  const element = find(root, selector);
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  ) {
    return element;
  }
  throw new Error(`${selector} is not a form control`);
}

/** The button whose text is exactly `text`, if any. */
export function buttonNamed(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((button) => button.textContent === text);
}

/** Clicks inside `act` and lets the resulting updates settle. */
export async function click(element: HTMLElement | undefined): Promise<void> {
  if (element === undefined) throw new Error('Nothing to click');
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}
