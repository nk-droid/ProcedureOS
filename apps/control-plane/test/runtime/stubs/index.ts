import { runEvidenceGateContract } from '../contract/evidence-gate.contract.js';
import { opaqueTx } from '../contract/harness.js';
import type { PortCaseResult } from '../contract/harness.js';
import { runHoldQueryContract } from '../contract/hold-query.contract.js';
import { runHumanTaskGatewayContract } from '../contract/human-task-gateway.contract.js';
import { runQualificationGatewayContract } from '../contract/qualification-gateway.contract.js';
import { InMemoryEvidenceGate } from './evidence-gate.stub.js';
import { InMemoryHoldQuery } from './hold-query.stub.js';
import { InMemoryHumanTaskGateway } from './human-task-gateway.stub.js';
import { InMemoryQualificationGateway } from './qualification-gateway.stub.js';

export { InMemoryEvidenceGate } from './evidence-gate.stub.js';
export { InMemoryHoldQuery } from './hold-query.stub.js';
export { InMemoryHumanTaskGateway } from './human-task-gateway.stub.js';
export { InMemoryQualificationGateway } from './qualification-gateway.stub.js';

/**
 * Runs every runtime port suite against the in-memory stubs (`pnpm contract-check -- --suite
 * runtime-ports`). Service actions are deferred (PRG-DEC-02), so there is no `ActionDispatchPort`
 * suite yet.
 */
export async function runRuntimePortContractsOnStubs(): Promise<PortCaseResult[]> {
  const holds = await runHoldQueryContract(() => {
    const port = new InMemoryHoldQuery();
    return Promise.resolve({ port, tx: opaqueTx(), placeHold: (seed) => port.placeHold(seed) });
  });
  const evidence = await runEvidenceGateContract(() => {
    const port = new InMemoryEvidenceGate();
    return Promise.resolve({
      port,
      tx: opaqueTx(),
      acceptEvidence: (o) => port.acceptEvidence(o),
      submitEvidence: (o) => port.submitEvidence(o),
    });
  });
  const qualification = await runQualificationGatewayContract(() => {
    const port = new InMemoryQualificationGateway();
    return Promise.resolve({ port, tx: opaqueTx(), openRecord: () => port.openRecord() });
  });
  const humanTask = await runHumanTaskGatewayContract(() => {
    const port = new InMemoryHumanTaskGateway();
    return Promise.resolve({
      port,
      tx: opaqueTx(),
      setEligible: (step, accounts) => port.setEligible(step, accounts),
      requireFields: (step, fields) => port.requireFields(step, fields),
    });
  });
  return [...holds, ...evidence, ...qualification, ...humanTask];
}
