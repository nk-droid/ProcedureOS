import type { AuthorizationService, Clock } from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import { Counter, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import {
  IamAuthorizationService,
  IdentityDirectory,
  PolicyStore,
  sodEngine,
} from '../modules/iam/index.js';
import type { AuthzDecisionEvent } from '../modules/iam/index.js';

/** S03 authorization metrics (S03 design §8); permission keys and codes only. */
export function authzTelemetry(metrics: Registry): (event: AuthzDecisionEvent) => void {
  const decisions = new Counter({
    name: 'pos_authz_decisions_total',
    help: 'Authorization decisions, by permission, outcome, code, principal type and control.',
    labelNames: ['permission', 'decision', 'code', 'principal_type', 'controlled'],
    registers: [metrics],
  });
  const duration = new Histogram({
    name: 'pos_authz_duration_seconds',
    help: 'Time to answer authorize, by control and whether groups were refreshed.',
    labelNames: ['controlled', 'group_refresh'],
    buckets: [0.001, 0.0025, 0.005, 0.01, 0.015, 0.025, 0.05, 0.15, 0.5, 2],
    registers: [metrics],
  });
  return (event) => {
    const controlled = String(event.controlled);
    decisions.inc({
      permission: event.permission,
      decision: event.decision,
      code: event.code ?? 'NONE',
      principal_type: event.principalType,
      controlled,
    });
    duration.observe(
      { controlled, group_refresh: String(event.groupRefresh) },
      event.durationMs / 1000,
    );
  };
}

export type AuthorizationDeps = {
  readonly db: Pick<Database, 'withReadTx'>;
  readonly clock: Clock;
  readonly onDecision?: (event: AuthzDecisionEvent) => void;
};

/**
 * S03's `authorize` (IF-09) for the S9 stage: policies per tenant, the principal directory (group
 * refresh arrives with the S15 gateway, T03-015) and the SoD engine.
 */
export function composeAuthorization(
  deps: AuthorizationDeps,
): Pick<AuthorizationService, 'authorize'> {
  return new IamAuthorizationService({
    db: deps.db,
    clock: deps.clock,
    policies: new PolicyStore({ clock: deps.clock }),
    directory: new IdentityDirectory({ clock: deps.clock }),
    sod: sodEngine,
    ...(deps.onDecision === undefined ? {} : { onDecision: deps.onDecision }),
  });
}
