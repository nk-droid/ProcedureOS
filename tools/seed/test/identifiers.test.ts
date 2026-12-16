import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { repoRoot, REGISTRY_PATH } from '../src/paths.js';
import {
  buildIndex,
  checkRegistry,
  differingDimensions,
  parseRegistry,
  type IdentifierRegistry,
} from '../src/validate/identifiers.js';

const text = readFileSync(join(repoRoot, REGISTRY_PATH), 'utf8');
const registry = parseRegistry(text);
const clone = (): IdentifierRegistry => structuredClone(registry);

describe('identifier registry (T19-012)', () => {
  it('parses and is internally consistent', () => {
    expect(checkRegistry(registry)).toEqual([]);
  });

  it('declares the story identifiers of PRG-DEC-02', () => {
    const index = buildIndex(registry);
    for (const id of [
      'SUP-ACME',
      'SUP-ACME-SITE-01',
      'NS-PLANT-01',
      'BRK-17',
      'QR-101',
      'QR-105',
      'INSP-311',
      'NCR-204',
      'CAPA-88',
      'NCR-219',
      'NCR-226',
      'SQ-4.3',
      'SQ-4.5',
      'F-UNKNOWN/AMBIGUOUS-IDENTITY',
    ])
      expect([id, index.has(id)]).toEqual([id, true]);
  });

  it('S19-AC-005: each scope differs from SCOPE-A only in its declared dimensions', () => {
    const baseline = registry.scopes.find((s) => s.baseline === true);
    expect(baseline?.key).toBe('SCOPE-A');
    const others = registry.scopes.filter((s) => s !== baseline);
    expect(others.map((s) => s.key)).toEqual(['SCOPE-B', 'SCOPE-C', 'SCOPE-D', 'SCOPE-E']);
    for (const s of others)
      expect({ key: s.key, dims: differingDimensions(s, baseline!) }).toEqual({
        key: s.key,
        dims: s.differsIn,
      });
  });

  it('rejects a scope that differs in an undeclared dimension', () => {
    const reg = clone();
    reg.scopes[1]!.revision = 'D'; // SCOPE-B now differs in site and revision
    expect(checkRegistry(reg).map((i) => i.message)).toEqual([
      'SCOPE-B: differs from SCOPE-A in [supplierSite,revision], declared [supplierSite]',
    ]);
  });

  it('rejects a site that belongs to another supplier and an unknown revision', () => {
    const reg = clone();
    reg.scopes[0]!.supplierSite = 'SUP-ACMA-SITE-01';
    reg.batches[0]!.revision = 'Z';
    const messages = checkRegistry(reg).map((i) => i.message);
    expect(messages).toContain('SCOPE-A: site SUP-ACMA-SITE-01 does not belong to SUP-ACME');
    expect(messages).toContain('LOT-2611-047: BRK-17 has no revision Z');
  });

  it('rejects an identifier declared under two kinds and a run on the wrong scope', () => {
    const reg = clone();
    reg.plants.push({ id: 'BRK-17', display: 'clash' });
    reg.runs[0]!.scope = 'SCOPE-B';
    const messages = checkRegistry(reg).map((i) => i.message);
    expect(messages).toContain('BRK-17 is declared as plant, component');
    expect(messages).toContain('RUN-HISTORICAL: scope SCOPE-B differs from QR-101 scope');
  });

  it('is case sensitive and rejects malformed identifiers at parse time', () => {
    expect(() => parseRegistry(text.replace('id: NS-PLANT-02', 'id: ns-plant-02'))).toThrow();
  });
});
