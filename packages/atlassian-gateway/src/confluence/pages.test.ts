import { describe, expect, expectTypeOf, it } from 'vitest';
import { PRINCIPALS, contextFor } from '../../test/support/context.js';
import {
  ADF_VALUE,
  PAGE_ID,
  SITE_BASE,
  SPACE_ID,
  STORAGE_VALUE,
  WEB_PATH,
  v2Page,
  withBody,
} from '../../test/support/confluence.js';
import { ManualTime } from '../../test/support/manual-time.js';
import { ScriptedTransport, json, respond } from '../../test/support/scripted-transport.js';
import type { Reply } from '../../test/support/scripted-transport.js';
import type { GatewayCall } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { PolicyViolationSignal } from '../hooks.js';
import { createGatewayCore } from '../http/request.js';
import { createConfluenceClient } from './client.js';
import type { ConfluencePageBody } from './types.js';

const USER = contextFor(PRINCIPALS.USER);
const JOB = contextFor(PRINCIPALS.SYSTEM_JOB);
const APP = contextFor(PRINCIPALS.APP);
const AGENT = contextFor(PRINCIPALS.AGENT_ON_BEHALF_OF_USER);

function setup(replies: readonly Reply[]) {
  const time = new ManualTime();
  const transport = new ScriptedTransport(time, replies);
  const violations: PolicyViolationSignal[] = [];
  const core = createGatewayCore({
    transport,
    clock: time,
    scheduler: time,
    random: () => 0.5,
    hooks: { onPolicyViolation: (s) => violations.push(s) },
  });
  const run = <T>(promise: Promise<T>): Promise<T> => time.run(promise);
  const fail = (promise: Promise<unknown>): Promise<GatewayError> =>
    time.run(promise).then(
      () => {
        throw new Error('expected the call to fail');
      },
      (error: unknown) => error as GatewayError,
    );
  return { time, transport, core, violations, run, fail };
}

describe('getPage as the user (S15-AC-001 offline, S15-DR-040)', () => {
  it('imports the ADF body with version, URL and retrievedAt as USER', async () => {
    const { core, transport, run, time } = setup([
      json(200, v2Page(withBody('atlas_doc_format', ADF_VALUE))),
    ]);
    const confluence = createConfluenceClient(core, {
      ctx: USER,
      operationClass: 'SOURCE_IMPORT',
      as: 'USER',
    });
    const { page, meta } = await run(confluence.getPage(PAGE_ID, { body: 'atlas_doc_format' }));

    expect(transport.calls).toEqual([
      {
        request: {
          product: 'CONFLUENCE',
          method: 'GET',
          path: `/wiki/api/v2/pages/${PAGE_ID}`,
          query: { 'body-format': 'atlas_doc_format' },
        },
        as: 'USER',
        atMs: time.ms,
      },
    ]);
    expect(page).toEqual({
      pageId: PAGE_ID,
      spaceId: SPACE_ID,
      status: 'current',
      title: 'QS-7.1 Torque wrench calibration',
      version: 7,
      versionCreatedAt: '2026-12-01T09:30:00.000Z',
      versionAuthorAccountId: 'acc-editor',
      minorEdit: false,
      createdAt: '2026-11-02T08:00:00.000Z',
      createdByAccountId: 'acc-author',
      webPath: WEB_PATH,
      webUrl: `${SITE_BASE}${WEB_PATH}`,
      body: { representation: 'atlas_doc_format', value: ADF_VALUE },
    });
    expect(meta).toEqual({
      retrievedAt: '2026-12-10T12:00:00.000Z',
      principalUsed: 'USER',
      transport: 'FORGE_REMOTE',
      durationMs: 0,
      accessContext: 'INVOKING_USER',
    });
    expectTypeOf(page.body).toEqualTypeOf<ConfluencePageBody<'atlas_doc_format'>>();
  });

  it('selects storage XHTML and a historical version for S04', async () => {
    const { core, transport, run } = setup([json(200, v2Page(withBody('storage', STORAGE_VALUE)))]);
    const confluence = createConfluenceClient(core, {
      ctx: USER,
      operationClass: 'SOURCE_IMPORT',
      as: 'USER',
    });
    const { page } = await run(confluence.getPage(PAGE_ID, { body: 'storage', version: 6 }));
    expect(page.body).toEqual({ representation: 'storage', value: STORAGE_VALUE });
    expect(transport.calls[0]?.request.query).toEqual({ 'body-format': 'storage', version: '6' });
  });

  it('lets an agent display a body as the user, and reads metadata only for none', async () => {
    const { core, transport, run } = setup([
      json(200, v2Page(withBody('storage', STORAGE_VALUE))),
      json(200, v2Page(withBody('storage', STORAGE_VALUE))),
    ]);
    const display = createConfluenceClient(core, {
      ctx: AGENT,
      operationClass: 'DISPLAY_READ',
      as: 'USER',
    });
    await expect(run(display.getPage(PAGE_ID, { body: 'storage' }))).resolves.toMatchObject({
      page: { body: { representation: 'storage' } },
    });
    const { page } = await run(display.getPage(PAGE_ID, { body: 'none' }));
    expect(page.body).toBeNull();
    expectTypeOf(page.body).toEqualTypeOf<null>();
    expect(transport.calls[1]?.request).not.toHaveProperty('query');
  });

  it('accepts a 3 MiB body under the 5 MiB page cap but not as a metadata read', async () => {
    const big = v2Page(withBody('storage', 'x'.repeat(3 * 1024 * 1024)));
    const { core, run, fail } = setup([json(200, big)]);
    const confluence = createConfluenceClient(core, {
      ctx: USER,
      operationClass: 'SOURCE_IMPORT',
      as: 'USER',
    });
    await expect(run(confluence.getPage(PAGE_ID, { body: 'storage' }))).resolves.toBeDefined();
    const error = await fail(confluence.getPage(PAGE_ID, { body: 'none' }));
    expect(error.code).toBe('SOURCE_RESPONSE_TOO_LARGE');
  });

  it('fails with SOURCE_UNAVAILABLE when the requested representation is missing', async () => {
    const { core, fail } = setup([json(200, v2Page(withBody('storage', STORAGE_VALUE)))]);
    const confluence = createConfluenceClient(core, {
      ctx: USER,
      operationClass: 'SOURCE_IMPORT',
      as: 'USER',
    });
    const error = await fail(confluence.getPage(PAGE_ID, { body: 'atlas_doc_format' }));
    expect(error).toMatchObject({ code: 'SOURCE_UNAVAILABLE', detail: { row: 'BODY_INVALID' } });
  });
});

describe('body reads outside user import and display (S15-DR-016, task T15-010 AC 2)', () => {
  it('does not compile for an app getPage with a body, and the policy refuses it at runtime', async () => {
    const { core, transport, violations, fail } = setup([json(200, v2Page())]);
    const versionCheck = createConfluenceClient(core, {
      ctx: JOB,
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'APP',
    });

    // @ts-expect-error -- app-mode calls cannot request a page body
    const error = await fail(versionCheck.getPage(PAGE_ID, { body: 'storage' }));

    expect(error).toBeInstanceOf(GatewayError);
    expect(error).toMatchObject({
      code: 'FORBIDDEN',
      detail: { policyReason: 'FIELD_RESTRICTION' },
    });
    expect(transport.calls).toEqual([]);
    expect(violations).toEqual([
      expect.objectContaining({
        principalType: 'SYSTEM_JOB',
        operationClass: 'SOURCE_VERSION_METADATA',
        as: 'APP',
        reason: 'FIELD_RESTRICTION',
      }),
    ]);
  });

  it('does not compile for a user metadata-class call with a body either', async () => {
    const { core, transport, fail } = setup([json(200, v2Page())]);
    const userVersion = createConfluenceClient(core, {
      ctx: USER,
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'USER',
    });
    // @ts-expect-error -- only SOURCE_IMPORT and DISPLAY_READ may read a body
    const error = await fail(userVersion.getPage(PAGE_ID, { body: 'atlas_doc_format' }));
    expect(error.code).toBe('FORBIDDEN');
    expect(transport.calls).toEqual([]);
  });

  it('allows only none when the call type is not literal', async () => {
    const { core, transport, fail } = setup([json(200, v2Page())]);
    const call: GatewayCall = { ctx: APP, operationClass: 'DISPLAY_READ', as: 'APP' };
    const widened = createConfluenceClient(core, call);
    // @ts-expect-error -- a plain GatewayCall cannot prove it is a user import or display read
    const error = await fail(widened.getPage(PAGE_ID, { body: 'storage' }));
    // The principal policy denies an app display read before the content check.
    expect(error).toMatchObject({ code: 'FORBIDDEN', detail: { policyReason: 'PRINCIPAL_MODE' } });
    expect(transport.calls).toEqual([]);
  });

  it('cannot be widened by changing the call object after the client is created', async () => {
    const { core, transport, fail } = setup([json(200, v2Page(withBody('storage', '<p/>')))]);
    const call: { ctx: typeof USER; operationClass: GatewayCall['operationClass']; as: 'USER' } = {
      ctx: USER,
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'USER',
    };
    const client = createConfluenceClient(core, call);
    call.operationClass = 'SOURCE_IMPORT';
    const error = await fail(client.getPage(PAGE_ID, { body: 'storage' as 'none' }));
    expect(error).toMatchObject({
      code: 'FORBIDDEN',
      detail: { policyReason: 'FIELD_RESTRICTION' },
    });
    expect(transport.calls).toEqual([]);
  });
});

describe('getPageVersionMetadata (S15-DR-016)', () => {
  it('reads version and status as the app with no body and no body parameter', async () => {
    const { core, transport, run } = setup([json(200, v2Page(withBody('storage', STORAGE_VALUE)))]);
    const confluence = createConfluenceClient(core, {
      ctx: JOB,
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'APP',
    });
    const result = await run(confluence.getPageVersionMetadata(PAGE_ID));
    expect(result).toEqual({
      pageId: PAGE_ID,
      spaceId: SPACE_ID,
      status: 'current',
      version: 7,
      versionCreatedAt: '2026-12-01T09:30:00.000Z',
      versionAuthorAccountId: 'acc-editor',
      minorEdit: false,
      meta: expect.objectContaining({
        principalUsed: 'APP',
        accessContext: 'APP_SERVICE_PRINCIPAL',
      }) as unknown,
    });
    expect(transport.calls[0]).toMatchObject({
      request: {
        method: 'GET',
        path: `/wiki/api/v2/pages/${PAGE_ID}`,
        query: { status: 'current,archived,trashed,deleted' },
      },
      as: 'APP',
    });
  });

  it('reports a trashed page as trashed', async () => {
    const { core, run } = setup([json(200, v2Page({ status: 'trashed' }))]);
    const confluence = createConfluenceClient(core, {
      ctx: APP,
      operationClass: 'SOURCE_VERSION_METADATA',
      as: 'APP',
    });
    await expect(run(confluence.getPageVersionMetadata(PAGE_ID))).resolves.toMatchObject({
      status: 'trashed',
    });
  });
});

describe('trashed and missing pages (task T15-010 edge case)', () => {
  const importer = (core: ReturnType<typeof setup>['core']) =>
    createConfluenceClient(core, { ctx: USER, operationClass: 'SOURCE_IMPORT', as: 'USER' });

  it('returns NOT_FOUND for a body read of a page the upstream reports as trashed', async () => {
    const trashed = v2Page({ status: 'trashed', ...withBody('storage', STORAGE_VALUE) });
    const { core, fail } = setup([json(200, trashed)]);
    const error = await fail(importer(core).getPage(PAGE_ID, { body: 'storage' }));
    expect(error).toMatchObject({ code: 'NOT_FOUND', retryable: false });
  });

  it('returns NOT_FOUND when the upstream hides a trashed page behind 404', async () => {
    const { core, fail } = setup([respond(404)]);
    const error = await fail(importer(core).getPage(PAGE_ID, { body: 'atlas_doc_format' }));
    expect(error).toMatchObject({ code: 'NOT_FOUND', detail: { row: 'HTTP_404' } });
  });
});

describe('input validation before any I/O (S15-DR-019)', () => {
  it('rejects malformed page IDs, versions and body selections', async () => {
    const { core, transport, fail } = setup([json(200, v2Page())]);
    const confluence = createConfluenceClient(core, {
      ctx: USER,
      operationClass: 'SOURCE_IMPORT',
      as: 'USER',
    });
    const attempts: Promise<unknown>[] = [
      confluence.getPage('../1', { body: 'none' }),
      confluence.getPage('1/versions', { body: 'none' }),
      confluence.getPage('１２３', { body: 'none' }),
      confluence.getPage('', { body: 'none' }),
      confluence.getPage(PAGE_ID, { body: 'none', version: 0 }),
      confluence.getPage(PAGE_ID, { body: 'none', version: 1.5 }),
      confluence.getPage(PAGE_ID, { body: 'view' as 'none' }),
      confluence.getPage(PAGE_ID, { body: 'toString' as 'none' }),
      confluence.getPageVersionMetadata('123 OR 1=1'),
    ];
    const codes = await Promise.all(attempts.map((p) => fail(p).then((e) => e.code)));
    expect(codes).toEqual(attempts.map(() => 'VALIDATION_FAILED'));
    expect(transport.calls).toEqual([]);
  });
});
