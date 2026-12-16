import { describe, expect, it } from 'vitest';
import { scopeDimensionsOf } from './scope-dimensions.js';

describe('scopeDimensionsOf', () => {
  it('maps the bound values to canonical kinds, the revision under its component', () => {
    expect(
      scopeDimensionsOf({
        supplier: 'SUP-ACME',
        supplierSite: 'SUP-ACME-SITE-01',
        receivingPlant: 'NS-PLANT-01',
        component: 'BRK-17',
        revision: 'C',
      }),
    ).toEqual([
      { dimension: 'supplier', canonicalKind: 'SUPPLIER', canonicalId: 'SUP-ACME' },
      {
        dimension: 'supplierSite',
        canonicalKind: 'SUPPLIER_SITE',
        canonicalId: 'SUP-ACME-SITE-01',
      },
      { dimension: 'receivingPlant', canonicalKind: 'RECEIVING_PLANT', canonicalId: 'NS-PLANT-01' },
      { dimension: 'component', canonicalKind: 'COMPONENT', canonicalId: 'BRK-17' },
      { dimension: 'revision', canonicalKind: 'COMPONENT_REVISION', canonicalId: 'BRK-17/C' },
    ]);
  });

  it('leaves out missing, empty and unknown dimensions', () => {
    expect(scopeDimensionsOf({ supplier: '', component: 7, plant: 'X' })).toEqual([]);
  });
});
