import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MigrationFileError, checksumOf, parseMigration, readMigrations } from './files.js';

const bytes = (text: string) => new TextEncoder().encode(text);

const dirWith = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'pos-migrations-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};

describe('parseMigration', () => {
  it('reads version, name and checksum', () => {
    const m = parseMigration('0007_kernel_feature_flags.sql', bytes('SELECT 1;\n'));
    expect(m).toMatchObject({
      version: 7,
      name: '0007_kernel_feature_flags',
      transactional: true,
      contractPhase: undefined,
    });
    expect(m.checksum).toBe(checksumOf(bytes('SELECT 1;\n')));
    expect(m.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('honours header directives', () => {
    const noTx = parseMigration(
      '0002_kernel_x.sql',
      bytes(
        '-- 0002_kernel_x.sql\n-- pos:no-transaction\n\nCREATE INDEX CONCURRENTLY i ON t (c);\n',
      ),
    );
    expect(noTx.transactional).toBe(false);
    const late = parseMigration('0002_kernel_x.sql', bytes('SELECT 1;\n-- pos:no-transaction\n'));
    expect(late.transactional).toBe(true);
    const contract = parseMigration(
      '0003_kernel_y.sql',
      bytes('ALTER TABLE t ADD c int;\n-- pos:contract-phase PRG-DEC-07\nALTER TABLE t DROP d;\n'),
    );
    expect(contract.contractPhase).toBe('PRG-DEC-07');
  });

  it('rejects bad names, conflicting decisions and invalid UTF-8', () => {
    expect(() => parseMigration('1_x.sql', bytes(''))).toThrow(MigrationFileError);
    expect(() =>
      parseMigration(
        '0001_kernel_x.sql',
        bytes('-- pos:contract-phase PRG-DEC-01\n-- pos:contract-phase PRG-DEC-02\n'),
      ),
    ).toThrow(/more than one/);
    expect(() => parseMigration('0001_kernel_x.sql', new Uint8Array([0xff]))).toThrow(TypeError);
  });
});

describe('readMigrations', () => {
  it('orders contiguous files', () => {
    const dir = dirWith({
      '0002_kernel_b.sql': 'SELECT 2;',
      '0001_kernel_a.sql': 'SELECT 1;',
      'README.md': 'ignored',
    });
    expect(readMigrations(dir).map((m) => m.name)).toEqual(['0001_kernel_a', '0002_kernel_b']);
  });

  it('rejects gaps and duplicates', () => {
    expect(() => readMigrations(dirWith({ '0002_kernel_b.sql': '' }))).toThrow(/gap/);
    expect(() =>
      readMigrations(dirWith({ '0001_kernel_a.sql': '', '0001_kernel_b.sql': '' })),
    ).toThrow(/gap or duplicate at 0002/);
  });
});
