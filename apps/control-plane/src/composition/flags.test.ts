import {
  AUTHENTICATED_ONLY,
  CommandRegistry,
  FlagRegistry,
  QueryRegistry,
  defineCommand,
  defineFlag,
  defineQuery,
  setFeatureFlagCommand,
  AuditPayloadRegistry,
} from '@procedureos/kernel';
import type { NotificationHandlers } from '@procedureos/kernel';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkFlagReferences, composeFlags, flagDefinitions, flagTelemetry } from './flags.js';
import { CompositionError } from './ports.js';
import { registryRecorder } from '../kernel/metrics.js';

const linesOf = async (metrics: Registry, prefix: string) =>
  (await metrics.metrics()).split('\n').filter((line) => line.startsWith(prefix));

const recordingLogger = () => {
  const logged: [string, object][] = [];
  const log = (fields: object, event: string) => logged.push([event, fields]);
  return { logged, logger: { info: log, warn: log } };
};

const GATE = defineFlag({
  key: 'pos.x.enabled',
  type: 'boolean',
  default: false,
  owner: 'S02',
  description: 'Gates the probes',
});
const LAYOUT = defineFlag({
  key: 'pos.runtime.stepLayout',
  type: 'variant',
  variants: ['compact', 'two-column'],
  default: 'compact',
  owner: 'S10',
  description: 'Layout of the step screen',
});

const probeCommand = (name: string, flag?: string) =>
  defineCommand({
    name,
    payload: z.strictObject({}),
    result: z.strictObject({}),
    permission: 'procedure.author',
    ...(flag === undefined ? {} : { flag }),
    handler: () => Promise.resolve({ result: {}, revisions: {} }),
  });

const probeQuery = (name: string, flag?: string) =>
  defineQuery({
    name,
    params: z.strictObject({}),
    kind: 'GET',
    result: z.strictObject({}),
    permission: AUTHENTICATED_ONLY,
    ...(flag === undefined ? {} : { flag }),
    handler: () => Promise.resolve({}),
  });

describe('flagDefinitions', () => {
  it('is sealed: module flags register before composition', () => {
    expect(flagDefinitions().sealed).toBe(true);
  });
});

describe('checkFlagReferences (S02-DR-016, S02-DR-110)', () => {
  const definitions = new FlagRegistry().register(GATE).register(LAYOUT).seal();

  it('passes operations gated by a defined boolean flag, and ungated ones', () => {
    expect(() => {
      checkFlagReferences({
        definitions,
        commands: new CommandRegistry()
          .register(probeCommand('runProbe', GATE.key))
          .register(
            setFeatureFlagCommand({ flags: definitions, payloads: new AuditPayloadRegistry() }),
          )
          .seal(),
        queries: new QueryRegistry().registerKernel(probeQuery('getProbe', GATE.key)).seal(),
      });
    }).not.toThrow();
  });

  it('refuses an operation gated by an undefined or a variant flag', () => {
    const check = () => {
      checkFlagReferences({
        definitions,
        commands: new CommandRegistry().register(probeCommand('runProbe', 'pos.x.missing')).seal(),
        queries: new QueryRegistry().registerKernel(probeQuery('getProbe', LAYOUT.key)).seal(),
      });
    };
    expect(check).toThrow(CompositionError);
    expect(check).toThrow(
      '2 operation(s) are gated by an unusable flag: ' +
        'command runProbe is gated by pos.x.missing, which is not defined; ' +
        'query getProbe is gated by pos.runtime.stepLayout, which is not a boolean flag',
    );
  });
});

describe('flagTelemetry (S02 design §8)', () => {
  it('counts evictions and expired flags, and reports whether the cache hears pos_flags', async () => {
    const metrics = new Registry();
    const { logged, logger } = recordingLogger();
    const telemetry = flagTelemetry(registryRecorder(metrics, { flag: ['pos.x.enabled'] }), logger);
    const up = () => linesOf(metrics, 'pos_flag_cache_listener_up ');
    expect(await up()).toEqual(['pos_flag_cache_listener_up 0']);

    telemetry.onListenerEvent({ type: 'listening', reconnected: false });
    expect(await up()).toEqual(['pos_flag_cache_listener_up 1']);
    telemetry.onListenerEvent({ type: 'changed', key: GATE.key });
    telemetry.onListenerEvent({ type: 'changed', key: undefined });
    telemetry.onListenerEvent({ type: 'lost', errorName: 'Error' });
    expect(await up()).toEqual(['pos_flag_cache_listener_up 0']);
    telemetry.onListenerEvent({
      type: 'connect_failed',
      attempt: 1,
      retryInMs: 150,
      errorName: 'Error',
    });
    telemetry.onListenerEvent({ type: 'listening', reconnected: true });
    telemetry.onListenerEvent({ type: 'closed' });
    expect(await up()).toEqual(['pos_flag_cache_listener_up 0']);
    telemetry.onExpired(GATE.key);
    telemetry.onExpired(GATE.key);

    expect(await linesOf(metrics, 'pos_flag_cache_invalidations_total ')).toEqual([
      'pos_flag_cache_invalidations_total 2',
    ]);
    expect(await linesOf(metrics, 'pos_flag_expired_total{')).toEqual([
      'pos_flag_expired_total{key="pos.x.enabled"} 2',
    ]);
    expect(logged).toEqual([
      ['flags.listener.listening', { reconnected: false }],
      ['flag.changed', { flagKey: 'pos.x.enabled' }],
      ['flag.changed', { flagKey: null }],
      ['flags.listener.lost', { errorName: 'Error' }],
      ['flags.listener.connect_failed', { attempt: 1, retryInMs: 150, errorName: 'Error' }],
      ['flags.listener.listening', { reconnected: true }],
    ]);
  });
});

describe('composeFlags', () => {
  const noDatabase = () => Promise.reject(new Error('no database in this test'));

  it('reads the registered flags and listens on pos_flags once started, until closed', async () => {
    const metrics = new Registry();
    const sessions: { channels: readonly string[]; handlers: NotificationHandlers }[] = [];
    let closed = 0;
    const flags = composeFlags({
      definitions: new FlagRegistry().register(GATE).seal(),
      db: {
        withReadTx: noDatabase,
        listen: (_pool, channels, handlers) => {
          sessions.push({ channels, handlers });
          return Promise.resolve({
            close: () => {
              closed += 1;
              return Promise.resolve();
            },
          });
        },
      },
      clock: new FixedClock('2026-12-11T09:00:00.000Z'),
      telemetry: flagTelemetry(
        registryRecorder(metrics, { flag: ['pos.x.enabled'] }),
        recordingLogger().logger,
      ),
    });

    await expect(flags.reader.snapshot(trustedContext(), ['pos.x.other'])).rejects.toMatchObject({
      invariant: 'flags.unknown_key',
    });
    await expect(flags.reader.snapshot(trustedContext(), [GATE.key])).rejects.toThrow(
      'no database in this test',
    );

    expect(sessions).toEqual([]);
    await flags.changes.start();
    sessions[0]?.handlers.onNotification('pos_flags', GATE.key);
    await flags.changes.close();
    expect([sessions.map((s) => s.channels), closed]).toEqual([[['pos_flags']], 1]);
    expect(await linesOf(metrics, 'pos_flag_cache_invalidations_total ')).toEqual([
      'pos_flag_cache_invalidations_total 1',
    ]);
  });
});
