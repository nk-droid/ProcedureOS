import type { CorrelationId } from '@procedureos/contracts';
import type { CommandRequest, CommandResponse } from '@procedureos/kernel';
import { trustedContext } from '@procedureos/kernel/testing';
import type { FastifyBaseLogger } from 'fastify';
import { describe, expect, it } from 'vitest';
import { TokenVault } from '../fit/token-vault.js';
import type { BuiltContext } from '../fit/context-builder.js';
import { IDEMPOTENT_REPLAY_HEADER, commandDispatcher } from './command-dispatcher.js';
import type { DispatchInput } from './dispatch.js';

const CORRELATION = 'cor_01JF0000000000000000000009' as CorrelationId;
const context = trustedContext();
const bound: BuiltContext = {
  bound: true,
  context,
  tokens: TokenVault.capture({}, { userTokenAllowed: true }),
};

function harness(response: CommandResponse) {
  const requests: CommandRequest[] = [];
  const warnings: unknown[] = [];
  const ignored: string[] = [];
  const dispatcher = commandDispatcher({
    registry: {
      get: (name) => (name === 'setProbe' ? ({ maxBodyBytes: 4096 } as never) : undefined),
    },
    bus: {
      execute: (request) => {
        requests.push(request);
        request.onIdentityFieldsStripped?.(['payload.accountId']);
        return Promise.resolve(response);
      },
    },
    onIdentityFieldsIgnored: (fields) => ignored.push(...fields),
  });
  const input = (built: BuiltContext = bound): DispatchInput => ({
    name: 'setProbe',
    built,
    body: { command: 'setProbe' },
    correlationId: CORRELATION,
    signal: new AbortController().signal,
    log: { warn: (fields: unknown) => warnings.push(fields) } as unknown as FastifyBaseLogger,
  });
  return { dispatcher, requests, warnings, ignored, input };
}

const ok = { ok: true, result: null, correlationId: CORRELATION, revisions: {} } as const;

describe('commandDispatcher', () => {
  it('describes every name as tenant-bound, with a registered body limit', () => {
    const { dispatcher } = harness({ status: 200, body: ok, replayed: false });
    expect(dispatcher.describe('setProbe')).toEqual({
      tenantBinding: 'REQUIRED',
      maxBodyBytes: 4096,
    });
    // Unregistered names reach the bus, which refuses and records them at S3.
    expect(dispatcher.describe('noSuchCommand')).toEqual({ tenantBinding: 'REQUIRED' });
  });

  it('executes on the bus with the trusted context and the request deadline', async () => {
    const h = harness({ status: 202, body: ok, replayed: false });
    const input = h.input();

    const result = await h.dispatcher.dispatch(input);

    expect(result).toEqual({ status: 202, body: ok });
    expect(h.requests).toEqual([
      expect.objectContaining({ routeName: 'setProbe', ctx: context, signal: input.signal }),
    ]);
    expect(h.warnings).toEqual([{ correlationId: CORRELATION, fields: ['payload.accountId'] }]);
    expect(h.ignored).toEqual(['accountId']);
  });

  it('marks a replayed response (S02-DR-042)', async () => {
    const h = harness({ status: 200, body: ok, replayed: true });
    const result = await h.dispatcher.dispatch(h.input());
    expect(result.headers).toEqual({ [IDEMPOTENT_REPLAY_HEADER]: 'true' });
  });

  it('refuses an unbound context as a defect', async () => {
    const h = harness({ status: 200, body: ok, replayed: false });
    const unbound: BuiltContext = { bound: false, context, tokens: bound.tokens };
    await expect(h.dispatcher.dispatch(h.input(unbound))).rejects.toMatchObject({
      invariant: 'http.command_unbound',
    });
    expect(h.requests).toEqual([]);
  });
});
