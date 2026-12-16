import { describe, expect, it } from 'vitest';
import {
  MANUFACTURING_PACKAGE_VERSIONS,
  RECORD_DECISION_ACTION_REF,
  installedManufacturingPackage,
  manufacturingActions,
} from '../../src/index.js';
import { referenceEnvironment } from './support/compile-env.js';

/**
 * The embedded package (T19-001, thin) is what the package files say: same schemas, same
 * evidence contracts with the same hashes, same integrity. Fails when `package/` changed and
 * `package:embed` was not run.
 */
describe('installed manufacturing package', () => {
  it.each(MANUFACTURING_PACKAGE_VERSIONS)('matches package/ at %s', (version) => {
    const files = referenceEnvironment(version);
    expect(installedManufacturingPackage(version)).toEqual(files.packages[0]);
    expect(manufacturingActions()).toEqual(files.actions);
  });

  it('serves only installed versions and the decision action', () => {
    expect(installedManufacturingPackage('9.9.9')).toBeNull();
    expect(Object.keys(manufacturingActions())).toEqual([RECORD_DECISION_ACTION_REF]);
    const v10 = installedManufacturingPackage('1.0.0');
    expect(Object.keys(v10?.exports.evidenceContracts ?? {})).not.toContain(
      'evidence:first-article-inspection@1.1.0',
    );
  });
});
