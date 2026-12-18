/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  baseRoutes,
  bodyOf,
  main,
  mountShell,
  named,
  unmountShell,
} from '../../__tests__/harness.js';
import { EXECUTION_SLOTS } from '../../executions/slots.js';
import { registerEvidenceSlot } from '../register.js';
import { RUN_ID, missing, runView, submissionResult } from './data.js';

beforeEach(registerEvidenceSlot);
afterEach(() => {
  unmountShell();
  delete EXECUTION_SLOTS.evidenceSubmission;
});

const FIELDS = [
  {
    name: 'supplierId',
    valueType: 'string',
    required: true,
    default: 'SUP-ACME',
    defaultSource: 'SCOPE',
    scopeDimension: 'supplier',
  },
  {
    name: 'findingRefs',
    valueType: 'list',
    required: true,
    default: ['jira:issue:66405', 'jira:issue:66406'],
    defaultSource: 'FINDINGS',
  },
  { name: 'suspectBatchIds', valueType: 'list', required: true },
  { name: 'quarantinedQuantity', valueType: 'decimal', required: true },
  { name: 'containmentEffectiveAt', valueType: 'datetime', required: true },
  { name: 'containmentStatus', valueType: 'enum', required: true, options: ['CONTAINED'] },
];

function withFields(fields: unknown) {
  const base = missing();
  const [item] = base.required as { contract: object }[];
  return { ...base, required: [{ ...item, contract: { ...item?.contract, fields } }] };
}

const mount = (evidence: unknown) =>
  mountShell(
    `/executions/${RUN_ID}?tab=evidence`,
    baseRoutes({
      getExecution: okResponse(runView()),
      getRequiredEvidence: okResponse(evidence),
      getDecisionExplanation: errResponse('NOT_FOUND'),
      submitEvidence: okResponse(submissionResult),
    }),
  );

describe('Typed evidence fields from the contract', () => {
  it('renders labelled typed inputs and submits the unchanged payload shape', async () => {
    const { container, requests } = await mount(withFields(FIELDS));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="evidence-typed-fields"]')).not.toBeNull();
    });
    const root = main(container);
    // No free-form rows; the scope field is one locked line.
    expect(root.querySelector('input[name="field-key-0"]')).toBeNull();
    expect(find(root, '[data-testid="evidence-locked"]').textContent).toContain('SUP-ACME');
    expect(root.textContent).toContain('Quarantined quantity');
    expect(find(root, '[data-field="findingRefs"]').querySelectorAll('input:checked')).toHaveLength(
      2,
    );
    expect(buttonNamed(container, 'Submit evidence')?.getAttribute('aria-disabled')).toBe('true');

    await setFieldValue(findField(root, 'input[name="quarantinedQuantity"]'), '480');
    await setFieldValue(
      findField(root, 'input[name="containmentEffectiveAt"]'),
      '2026-12-15T08:00',
    );
    const tags = findField(root, 'input[aria-label="Suspect batch ids"]');
    await setFieldValue(tags, 'LOT-1, LOT-2');
    await act(async () => {
      tags.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await Promise.resolve();
    });
    await click(buttonNamed(container, 'Submit evidence'));
    await waitFor(() => {
      expect(named(requests, 'submitEvidence')).toHaveLength(1);
    });
    const { content } = bodyOf(named(requests, 'submitEvidence')[0])?.payload as {
      content: { type: string; fields: Record<string, unknown> };
    };
    expect(content.type).toBe('STRUCTURED_VALUE');
    expect(content.fields).toEqual({
      supplierId: 'SUP-ACME',
      findingRefs: ['jira:issue:66405', 'jira:issue:66406'],
      suspectBatchIds: ['LOT-1', 'LOT-2'],
      quarantinedQuantity: '480',
      containmentEffectiveAt: new Date('2026-12-15T08:00').toISOString(),
      containmentStatus: 'CONTAINED',
    });
  });

  it('drops an unticked finding from the payload and fails the coverage check', async () => {
    const { container } = await mount(withFields(FIELDS));
    await waitFor(() => {
      expect(main(container).querySelector('[data-field="findingRefs"]')).not.toBeNull();
    });
    const box = find(main(container), '[data-field="findingRefs"] input');
    await click(box);
    const checks = find(main(container), '[data-testid="evidence-preview"]');
    const coverage = [...checks.querySelectorAll('li')].find((li) =>
      li.textContent.includes('Every finding'),
    );
    expect(coverage?.getAttribute('data-pass')).toBe('false');
  });

  it('lays out a JSON field line by line when the field is left', async () => {
    const { container } = await mount(
      withFields([{ name: 'documents', valueType: 'objectList', required: true }]),
    );
    await waitFor(() => {
      expect(main(container).querySelector('textarea[name="documents"]')).not.toBeNull();
    });
    const field = findField(main(container), 'textarea[name="documents"]');
    await setFieldValue(field, '[{"documentType":"TAX_CERTIFICATE"}]');
    await act(async () => {
      field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await Promise.resolve();
    });
    expect((field as HTMLTextAreaElement).value).toBe(
      '[\n  {\n    "documentType": "TAX_CERTIFICATE"\n  }\n]',
    );
    expect(field.className).toContain('pos-input--code');
    // Anything that is not JSON yet stays exactly as typed.
    await setFieldValue(field, '[{"documentType":');
    await act(async () => {
      field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await Promise.resolve();
    });
    expect((field as HTMLTextAreaElement).value).toBe('[{"documentType":');
  });

  it('keeps the free-form rows when the server sends no fields', async () => {
    const { container } = await mount(missing());
    await waitFor(() => {
      expect(main(container).querySelector('input[name="field-key-0"]')).not.toBeNull();
    });
    expect(main(container).querySelector('[data-testid="evidence-typed-fields"]')).toBeNull();
  });
});
