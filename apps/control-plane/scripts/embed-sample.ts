// Writes src/modules/sample/fixtures/sample-content.generated.ts from the repository fixtures
// (judge path A1): pnpm --filter @procedureos/control-plane sample:embed
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSampleContent, renderSampleContent } from './sample-content.js';

const out = join(import.meta.dirname, '../src/modules/sample/fixtures/sample-content.generated.ts');
writeFileSync(out, renderSampleContent(await buildSampleContent()));
