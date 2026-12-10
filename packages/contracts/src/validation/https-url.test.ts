import { describe, expect, it } from 'vitest';
import { zHttpsUrl } from './index.js';

const ok = (value: string, allowedHosts?: readonly string[]) =>
  zHttpsUrl(allowedHosts === undefined ? {} : { allowedHosts }).safeParse(value).success;

describe('zHttpsUrl', () => {
  it('accepts public https URLs', () => {
    expect(ok('https://example.com/path?q=1#frag')).toBe(true);
    expect(ok('https://api.example.org:8443/v1')).toBe(true);
  });

  it.each([
    ['http', 'http://example.com/'],
    ['javascript', 'javascript:alert(1)'],
    ['ftp', 'ftp://example.com/'],
    ['userinfo', 'https://user@example.com/'],
    ['credentials', 'https://user:pass@example.com/'],
    ['cloud metadata IP', 'https://169.254.169.254/latest/meta-data'],
    ['decimal IPv4', 'https://2852039166/'],
    ['hex IPv4', 'https://0xA9FEA9FE/'],
    ['private IPv4', 'https://10.0.0.1/'],
    ['loopback IPv4', 'https://127.0.0.1/'],
    ['IPv6 loopback', 'https://[::1]/'],
    ['IPv6 link-local', 'https://[fe80::1]/'],
    ['IPv4-mapped IPv6', 'https://[::ffff:169.254.169.254]/'],
    ['localhost', 'https://localhost/'],
    ['localhost with dot and case', 'https://LOCALHOST./'],
    ['localhost subdomain', 'https://api.localhost/'],
    ['single-label host', 'https://metadata/'],
    ['mDNS name', 'https://printer.local/'],
    ['internal name', 'https://metadata.google.internal/'],
    ['not a URL', 'example.com'],
    ['empty', ''],
  ])('rejects %s', (_label, value) => {
    expect(ok(value)).toBe(false);
  });

  it('applies exact and wildcard allow-list entries', () => {
    const hosts = ['example.com', '*.example.org'];
    expect(ok('https://example.com/a', hosts)).toBe(true);
    expect(ok('https://cp.example.org/a', hosts)).toBe(true);
    expect(ok('https://example.org/a', hosts)).toBe(false);
    expect(ok('https://evil-example.org/a', hosts)).toBe(false);
    expect(ok('https://example.com.evil.net/a', hosts)).toBe(false);
  });

  it('compares IDN hosts in punycode', () => {
    expect(ok('https://xn--bcher-kva.example/', ['bücher.example'])).toBe(true);
    expect(ok('https://bücher.example/', ['xn--bcher-kva.example'])).toBe(true);
    expect(ok('https://bucher.example/', ['bücher.example'])).toBe(false);
  });

  it('rejects URLs over 2048 characters', () => {
    expect(ok(`https://example.com/${'a'.repeat(2048)}`)).toBe(false);
  });
});
