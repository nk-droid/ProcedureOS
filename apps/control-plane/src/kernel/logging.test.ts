import { Writable } from 'node:stream';
import { Secret } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { FORGE_TOKEN_HEADERS } from './fit/claim-paths.js';
import { REDACTED_LOG_PATHS, accountPseudonymizer, createLogger } from './logging.js';

const ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';

describe('accountPseudonymizer (S02-DR-120)', () => {
  const pseudonymize = accountPseudonymizer(new Secret(new Uint8Array(32).fill(1)));

  it('is a stable 64-hex HMAC that does not contain the account ID', () => {
    const value = pseudonymize(ACCOUNT);
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(value).toBe(pseudonymize(ACCOUNT));
    expect(value).not.toContain(ACCOUNT);
  });

  it('differs per account and per salt', () => {
    const other = accountPseudonymizer(new Secret(new Uint8Array(32).fill(2)));
    expect(pseudonymize(ACCOUNT)).not.toBe(pseudonymize(`${ACCOUNT}x`));
    expect(pseudonymize(ACCOUNT)).not.toBe(other(ACCOUNT));
  });
});

describe('log redaction (S15 design §5.4, S15-DR-018)', () => {
  const USER = 'user-token-canary-Qr56';
  const APP = 'system-token-canary-St78';

  function capture() {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString('utf8'));
        callback();
      },
    });
    return { logger: createLogger({ level: 'info' }, sink), text: () => lines.join('') };
  }

  it('registers both Forge token header names', () => {
    for (const name of Object.values(FORGE_TOKEN_HEADERS)) {
      expect(REDACTED_LOG_PATHS).toContain(`headers["${name}"]`);
    }
  });

  it('censors token headers wherever a careless log puts them', () => {
    const { logger, text } = capture();
    const headers = {
      [FORGE_TOKEN_HEADERS.user]: `Bearer ${USER}`,
      [FORGE_TOKEN_HEADERS.app]: APP,
      accept: 'application/json',
    };
    logger.info({ headers }, 'test.headers');
    logger.info({ req: { headers } }, 'test.req_headers');
    logger.info({ request: { headers } }, 'test.request_headers');
    logger.info({ ...headers }, 'test.flat_headers');
    logger.child({ correlationId: 'cor_1' }).info({ headers }, 'test.child_headers');
    const out = text();
    expect(out).not.toContain(USER);
    expect(out).not.toContain(APP);
    expect(out.match(/\[REDACTED\]/g)?.length).toBe(10);
    expect(out).toContain('"accept":"application/json"');
  });
});
