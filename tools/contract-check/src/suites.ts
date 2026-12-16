import {
  fakeGatewayContractTarget,
  runGatewayContract,
} from '@procedureos/atlassian-gateway/testing';
import { runRuntimePortContractsOnStubs } from '../../../apps/control-plane/test/runtime/stubs/index.js';

/** One case outcome as the check reports it. */
export type SuiteCaseResult = {
  readonly id: string;
  readonly status: 'PASSED' | 'FAILED' | 'SKIPPED';
  readonly reason?: string;
};

/**
 * A provider contract suite registered with `pnpm contract-check`. Interim registry until S21
 * delivers the IF-46 harness and its parity reporting (S21 design §7); suites register here so
 * that harness can pick them up.
 */
export type ContractSuite = {
  /** The name `pnpm contract-check -- <name>` selects. */
  readonly name: string;
  readonly ifId: string;
  readonly owner: string;
  /** What the suite runs against. */
  readonly target: string;
  run(): Promise<readonly SuiteCaseResult[]>;
};

export const SUITES: readonly ContractSuite[] = [
  {
    name: 'atlassian-gateway',
    ifId: 'IF-10',
    owner: 'S15',
    target: 'fake transport, synthetic site',
    run: () => runGatewayContract(fakeGatewayContractTarget),
  },
  {
    name: 'runtime-ports',
    ifId: 'IF-30, IF-31, IF-32, IF-35',
    owner: 'S10',
    target: 'in-memory stubs',
    run: () => runRuntimePortContractsOnStubs(),
  },
];
