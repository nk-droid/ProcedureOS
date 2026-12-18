import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTENT } from '../src/modules/sample/index.js';
import { buildSampleContent } from './sample-content.js';

describe('the embedded sample content', () => {
  it('matches the S19 fixtures and the COMPACT_3 seed plan (run `pnpm sample:embed`)', async () => {
    expect(SAMPLE_CONTENT).toEqual(await buildSampleContent());
  });
});
