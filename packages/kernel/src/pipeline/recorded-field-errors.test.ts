import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fieldError, fieldErrorsFromZod } from './field-errors.js';
import {
  commandEnvelopeSchema,
  maskFieldErrorPath,
  recordedFieldErrors,
} from './recorded-field-errors.js';

const Step = z.strictObject({ name: z.string().max(10), tags: z.array(z.string()) });
const payload = z.strictObject({
  title: z.string().max(10),
  steps: z.array(Step).optional(),
  labels: z.record(z.string(), z.string().max(5)).optional(),
  byKey: z.record(z.string(), Step).optional(),
  pair: z.tuple([z.string(), z.number()]).optional(),
  choice: z
    .union([
      z.strictObject({ kind: z.literal('a'), a: z.string() }),
      z.strictObject({ b: z.number() }),
    ])
    .optional(),
  loose: z.object({ known: z.string() }).catchall(z.string().max(3)).optional(),
  lazy: z.lazy(() => Step).optional(),
  piped: z
    .string()
    .transform((s) => s.length)
    .optional(),
});
const envelope = commandEnvelopeSchema(payload);
const SECRET = 'CANARY_7b0d9f6e-1c1b-4e55-9a51-2c8d5ac0e8d1';

describe('maskFieldErrorPath', () => {
  it.each([
    ['', ''],
    ['payload', 'payload'],
    ['payload.title', 'payload.title'],
    ['expected[0].revision', 'expected[0].revision'],
    ['payload.steps[2].name', 'payload.steps[2].name'],
    ['payload.steps[2].tags[0]', 'payload.steps[2].tags[0]'],
    ['payload.pair[1]', 'payload.pair[1]'],
    ['payload.choice.a', 'payload.choice.a'],
    ['payload.choice.b', 'payload.choice.b'],
    ['payload.loose.known', 'payload.loose.known'],
    ['payload.lazy.tags[3]', 'payload.lazy.tags[3]'],
    ['payload.piped', 'payload.piped'],
  ])('keeps the declared path %s', (path, recorded) => {
    expect(maskFieldErrorPath(path, envelope)).toBe(recorded);
  });

  it.each([
    // Record and map keys, and catch-all keys, are client text: masked, the value schema goes on.
    [`payload.labels.${SECRET}`, 'payload.labels.*'],
    [`payload.byKey.${SECRET}.tags[1]`, 'payload.byKey.*.tags[1]'],
    [`payload.loose.${SECRET}`, 'payload.loose.*'],
    // Unknown keys and anything below them: one `*`.
    [SECRET, '*'],
    [`payload.${SECRET}`, 'payload.*'],
    [`payload.steps[0].${SECRET}.more[1]`, 'payload.steps[0].*'],
    [`payload.title.${SECRET}`, 'payload.title.*'],
    [`payload.title[0]`, 'payload.title.*'],
    [`payload.pair[7]`, 'payload.pair.*'],
    // A key with `.` or `[` in it splits, and each piece is matched or masked.
    [`payload.labels.a.b[c`, 'payload.labels.*.*'],
    [`payload.line clearance ${SECRET} before start`, 'payload.*'],
  ])('masks the client-chosen segments of %s', (path, recorded) => {
    expect(maskFieldErrorPath(path, envelope)).toBe(recorded);
  });

  it('names nothing below the payload of an unknown command', () => {
    expect(maskFieldErrorPath('payload.title', commandEnvelopeSchema(undefined))).toBe('payload.*');
    expect(maskFieldErrorPath('idempotencyKey', commandEnvelopeSchema(undefined))).toBe(
      'idempotencyKey',
    );
  });
});

describe('recordedFieldErrors', () => {
  it('records the S4 errors of a canary-keyed payload as declared paths, `*` and codes', () => {
    const body = { title: 'x'.repeat(11), labels: { [SECRET]: 'too long' }, [SECRET]: SECRET };
    const parsed = payload.safeParse(body);
    expect(parsed.success).toBe(false);
    const errors = fieldErrorsFromZod(parsed.error?.issues ?? [], body, ['payload']);
    expect(JSON.stringify(errors)).toContain(SECRET);

    const recorded = recordedFieldErrors(errors, payload);
    expect(JSON.stringify(recorded)).not.toContain(SECRET);
    expect(recorded).toEqual(
      expect.arrayContaining([
        { path: 'payload.title', code: 'TOO_BIG' },
        { path: 'payload.labels.*', code: 'TOO_BIG' },
        { path: 'payload.*', code: 'UNRECOGNIZED_KEY' },
      ]),
    );
  });

  it('masks paths a handler built from payload text', () => {
    expect(
      recordedFieldErrors(
        [
          fieldError(['payload', 'labels', SECRET], 'INVALID_FORMAT'),
          fieldError(['oops'], 'STALE'),
        ],
        payload,
      ),
    ).toEqual([
      { path: 'payload.labels.*', code: 'INVALID_FORMAT' },
      { path: '*', code: 'STALE' },
    ]);
  });
});
