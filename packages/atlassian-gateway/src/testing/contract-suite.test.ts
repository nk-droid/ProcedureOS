import { describe, expect, it } from 'vitest';
import {
  GATEWAY_CONTRACT_CASES,
  fakeGatewayContractTarget,
  runGatewayContract,
  runGatewayContractCase,
} from './contract-suite.js';
import type { GatewayContractTarget } from './contract-suite.js';
import { FakeAtlassianTransport } from './fake-transport.js';
import { SYNTHETIC_EXCHANGES } from './recorded-fixtures.js';

describe('IF-10 contract suite against the fake transport (T15-011)', () => {
  it.each(GATEWAY_CONTRACT_CASES.map((kase) => [kase.id, kase] as const))(
    '%s',
    async (_id, kase) => {
      let target: ReturnType<typeof fakeGatewayContractTarget> | undefined;
      const result = await runGatewayContractCase(kase, () => {
        target = fakeGatewayContractTarget();
        return target;
      });
      if (result.error instanceof Error) throw result.error;
      expect(result).toMatchObject({ status: 'PASSED' });
      // Every request the suite made has a recording (or a programmed fault).
      expect(target?.fake.unmatched.map((c) => c.request.path)).toEqual([]);
    },
  );

  it('has unique case IDs', () => {
    const ids = GATEWAY_CONTRACT_CASES.map((kase) => kase.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('contract runner', () => {
  it('skips fault and app-mode cases on a target without them, as on a live site', async () => {
    const results = await runGatewayContract(() => {
      const { transport, context, subjects, clock, scheduler, settle } =
        fakeGatewayContractTarget();
      return { transport, context, subjects, clock, scheduler, settle };
    });
    const skipped = results.filter((r) => r.status === 'SKIPPED').map((r) => r.id);
    expect(skipped).toEqual(
      GATEWAY_CONTRACT_CASES.filter((kase) => kase.requires.length > 0).map((kase) => kase.id),
    );
    expect(results.filter((r) => r.status === 'FAILED')).toEqual([]);
  });

  it('fails cases against a site that breaks the contract, saying why', async () => {
    const broken = (): GatewayContractTarget => {
      const target = fakeGatewayContractTarget();
      // A site whose issue reads succeed but whose list never says it was cut off.
      const fake = new FakeAtlassianTransport(
        SYNTHETIC_EXCHANGES.map((exchange) =>
          exchange.name === 'jira.searchJql page 1'
            ? {
                ...exchange,
                response: { status: 200, body: { issues: [], isLast: true } },
              }
            : exchange,
        ),
      );
      return { ...target, transport: fake, faults: fake };
    };
    const [result] = await runGatewayContract(
      broken,
      GATEWAY_CONTRACT_CASES.filter((kase) => kase.id === 'IF-10/jira.searchJql'),
    );
    expect(result).toMatchObject({
      status: 'FAILED',
      reason: 'searchJql: the subject issue project returned nothing',
    });
  });

  it('reports a factory that cannot build its target', async () => {
    const [first] = GATEWAY_CONTRACT_CASES;
    if (first === undefined) throw new Error('no cases');
    const result = await runGatewayContractCase(first, () => {
      throw new Error('missing live configuration');
    });
    expect(result).toMatchObject({
      status: 'FAILED',
      reason: 'target: Error: missing live configuration',
    });
  });
});
