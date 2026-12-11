import { describe, expect, it } from 'vitest';
import { checkPr, DONE_GATE_FROM } from '../src/pr-refs.js';
import { flagId, merge, scanText, specFor } from '../src/verify-flags.js';
import { lintGlossary } from '../src/glossary-lint.js';
import { brokenLinks, PRESENCE_ENFORCED_FROM } from '../src/docs-check.js';
import { nextAdrNumber, nextMigrationNumber, slugify } from '../src/gen.js';
import { parseEnvFile, requiredEnvKeys } from '../src/doctor.js';
import { resetAllowed } from '../src/dev-stack.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTableAfterHeader, splitRow } from '../src/lib/frontmatter.js';
import { INDEX_HEADER, LOG_HEADER, lintAdrs } from '../src/adr-lint.js';
import { checkMigrationFiles } from '../src/migrations-check.js';
import { addedPermissions, checkEnvSchema, scopeChangeAllowed } from '../src/forge-guards.js';

describe('pr-refs (S01-DR-022)', () => {
  const before = DONE_GATE_FROM - 1;
  it('accepts a conforming feat PR', () => {
    const r = checkPr(
      { title: 'feat(s01): add FIT verifier', body: 'x\nRefs: T01-012, S01-DR-045' },
      before,
    );
    expect(r).toEqual({ ok: true, errors: [], tasks: ['T01-012'] });
  });
  it('rejects non-conventional titles', () => {
    expect(checkPr({ title: 'Add stuff', body: '' }, before).ok).toBe(false);
    expect(checkPr({ title: 'feat: tiny', body: 'Refs: T01-001 S01-DR-001' }, before).ok).toBe(
      false,
    );
  });
  it('requires task and requirement refs for feat/fix/perf only', () => {
    expect(
      checkPr({ title: 'fix(kernel): handle null', body: 'Refs: T02-001' }, before).errors,
    ).toHaveLength(1);
    expect(checkPr({ title: 'docs(s01): update readme', body: '' }, before).ok).toBe(true);
    expect(
      checkPr({ title: 'perf(compiler): speed up CFG', body: 'Refs: NFR-PERF-003' }, before).errors,
    ).toHaveLength(1);
  });
  it('blocks DONE for tasks with OPEN verify flags from 16 Dec', () => {
    const pr = {
      title: 'feat(s01): finish spike',
      body: 'Refs: T01-018 SPK-01 S01-DR-054\n- [x] DONE',
    };
    expect(checkPr(pr, before, new Set(['T01-018'])).ok).toBe(true);
    expect(checkPr(pr, DONE_GATE_FROM, new Set(['T01-018'])).ok).toBe(false);
    expect(checkPr(pr, DONE_GATE_FROM, new Set(['T02-001'])).ok).toBe(true);
  });
});

describe('verify-flags (S01-DR-055)', () => {
  const md =
    '# Spec\n## 5.2 Algorithms\nalg check **[VERIFY: SPK-01]** and [VERIFY: SPK-02, SPK-05 scopes]\n';
  it('extracts flags with sections, multiple spikes and stable IDs', () => {
    const flags = scanText('plans/specs/01-foundation-devex/design.md', md);
    expect(flags).toHaveLength(2);
    expect(flags[0]).toMatchObject({ spec: 'S01', section: '5.2 Algorithms', spikes: ['SPK-01'] });
    expect(flags[1]?.spikes).toEqual(['SPK-02', 'SPK-05']);
    expect(scanText('plans/specs/01-foundation-devex/design.md', md)[0]?.id).toBe(flags[0]?.id);
    expect(flags[0]?.id).toMatch(/^vf_[0-9a-f]{12}$/);
  });
  it('distinguishes identical lines by occurrence', () => {
    const flags = scanText('docs/x.md', 'a [VERIFY: SPK-01]\na [VERIFY: SPK-01]\n');
    expect(new Set(flags.map((f) => f.id)).size).toBe(2);
    expect(flagId('f', 'a', 0)).not.toBe(flagId('f', 'a', 1));
  });
  it('maps owners', () => {
    expect(specFor('plans/specs/15-atlassian-integrations/tasks.md')).toBe('S15');
    expect(specFor('apps/control-plane/src/kernel/config.ts')).toBe('S02');
    expect(specFor('docs/ADR/ADR-001-x.md')).toBe('S01');
  });
  it('keeps statuses, adds new flags OPEN and archives removed ones', () => {
    const [a, b] = scanText('docs/x.md', 'one [VERIFY: SPK-01]\ntwo [VERIFY: SPK-03]\n');
    if (a === undefined || b === undefined) throw new Error('fixture');
    const existing = {
      version: 1 as const,
      entries: [
        { ...a, status: 'CONFIRMED' as const, evidence: 'SPK-01#q04' },
        { ...a, id: 'vf_000000000000', status: 'OPEN' as const },
      ],
      archived: [],
    };
    const { register, added, archived } = merge(existing, [a, b], '2026-12-10T00:00:00.000Z');
    expect(register.entries[0]).toMatchObject({ status: 'CONFIRMED', evidence: 'SPK-01#q04' });
    expect(register.entries[1]).toMatchObject({ status: 'OPEN', spikes: ['SPK-03'] });
    expect(added).toBe(1);
    expect(archived).toBe(1);
    expect(register.archived[0]).toMatchObject({
      id: 'vf_000000000000',
      archivedAt: '2026-12-10T00:00:00.000Z',
    });
  });
});

describe('glossary-lint (S01-DR-056)', () => {
  const entry = (t: string): string =>
    `### ${t}\n- **Definition:** d.\n- **Canonical identifier:** —\n- **Owner:** S01\n- **SRS:** —\n`;
  const doc = (body: string): string =>
    `---\ntitle: G\nowner: S01\nupdated: 2026-12-10\n---\n# Glossary\n${body}`;
  it('accepts sorted, complete entries', () => {
    expect(
      lintGlossary(doc(`## A\n${entry('Alpha')}${entry('audit event')}\n## B\n${entry('Beta')}`)),
    ).toEqual({ errors: [], entries: 3 });
  });
  it('flags unsorted, duplicate, misplaced and incomplete entries', () => {
    const bad = doc(
      `## A\n${entry('Beta')}${entry('Alpha')}${entry('Alpha')}### Apple\n- **Definition:** x\n`,
    );
    const { errors } = lintGlossary(bad, 10);
    expect(errors.join('\n')).toMatch(/not sorted/);
    expect(errors.join('\n')).toMatch(/duplicate term "Alpha"/);
    expect(errors.join('\n')).toMatch(/under section "A" but starts with "B"/);
    expect(errors.join('\n')).toMatch(/"Apple".*missing Canonical identifier, Owner, SRS/);
    expect(errors.join('\n')).toMatch(/at least 10 required/);
  });
});

describe('docs-check (S01-DR-033)', () => {
  it('ignores external links, anchors and code spans', () => {
    expect(
      brokenLinks('/nonexistent/x.md', '[a](https://x.test) [b](#top) `[c](missing.md)`'),
    ).toEqual([]);
    expect(brokenLinks('/nonexistent/x.md', '[c](missing.md)')).toEqual(['missing.md']);
  });
  it('enforces presence from 20 Dec 00:00 PT', () => {
    expect(new Date(PRESENCE_ENFORCED_FROM).toISOString()).toBe('2026-12-20T08:00:00.000Z');
  });
});

describe('generators', () => {
  it('numbers ADRs and migrations', () => {
    expect(nextAdrNumber(['ADR-001-a.md', 'ADR-017-b.md', 'README.md'])).toBe(18);
    expect(nextMigrationNumber(['0001_kernel_a.sql', '0002_iam_b.sql'])).toBe(3);
    expect(() => nextMigrationNumber(['0001_a.sql', '0003_b.sql'])).toThrow(/gap/);
    expect(() => nextMigrationNumber(['0001_a.sql', '0001_b.sql'])).toThrow(/gap or duplicate/);
    expect(slugify('Forge plus Remote: control plane!')).toBe('forge-plus-remote-control-plane');
  });
});

describe('doctor and dev-stack helpers', () => {
  it('reads required keys and env files', () => {
    expect(requiredEnvKeys('A=1 # required\nB=2\n# C=3 # required\nD= # required')).toEqual([
      'A',
      'D',
    ]);
    expect(parseEnvFile('A=1 # c\nB=\n')).toEqual({ A: '1', B: '' });
  });
  it('guards dev:reset (S01-DR-035)', () => {
    const local = 'postgres://u:p@localhost:5432/x';
    expect(
      resetAllowed({
        POS_ENV: 'local',
        DATABASE_URL_APP: local,
        DATABASE_URL_KERNEL: local,
        DATABASE_URL_MIGRATOR: local,
      }).ok,
    ).toBe(true);
    expect(resetAllowed({ POS_ENV: 'prod' }).ok).toBe(false);
    for (const key of ['DATABASE_URL_APP', 'DATABASE_URL_KERNEL', 'DATABASE_URL_MIGRATOR']) {
      const remote = resetAllowed({
        POS_ENV: 'local',
        DATABASE_URL_APP: local,
        [key]: 'postgres://u:p@prod.db:5432/x',
      });
      expect(remote).toEqual({ ok: false, reason: `${key} host "prod.db" is not local` });
    }
    expect(resetAllowed({ POS_ENV: 'local', DATABASE_URL_APP: '::' }).ok).toBe(false);
  });
});

describe('markdown tables', () => {
  it('splits rows honoring escaped pipes and code spans', () => {
    expect(splitRow('| a | `b|c` | d \\| e |')).toEqual(['a', '`b|c`', 'd | e']);
  });
  it('matches a header regardless of Prettier column padding', () => {
    const md = '| ID   | Name |\n| ---- | ---- |\n| A-01 | x    |\n\ntext';
    expect(parseTableAfterHeader(md, '| ID | Name |')).toEqual([['A-01', 'x']]);
    expect(parseTableAfterHeader(md, '| ID | Other |')).toBeNull();
  });
});

describe('adr-lint (S01-DR-052, S01-DR-053)', () => {
  const fixture = (logRows: string[], adrStatus = 'Proposed', spikeStatus = 'PLANNED'): string => {
    const dir = mkdtempSync(join(tmpdir(), 'adr-lint-'));
    mkdirSync(join(dir, 'spikes'));
    writeFileSync(
      join(dir, 'spikes', 'SPK-09-x.md'),
      `---\nid: SPK-09\ntitle: Fixture spike\nowner: S01\nstatus: ${spikeStatus}\ntimebox: 1d\nstart: 2026-12-10\ndue: 2026-12-11\ndecisions: []\nadrs: [ADR-001]\nconsumers: [S01]\n---\n\n# SPK-09 — X\n`,
    );
    writeFileSync(
      join(dir, 'ADR-001-x.md'),
      `---\nid: ADR-001\ntitle: Fixture ADR\nstatus: ${adrStatus}\nowner: S01\ndeciders: [S01]\ndate: 2026-12-10\nratifyBy: 2026-12-11\ndecisions: [D-01]\nspikes: [SPK-09]\n---\n\n# ADR-001 — X\n`,
    );
    writeFileSync(
      join(dir, 'README.md'),
      `${INDEX_HEADER.replace('| ADR |', '| ADR     |')}\n| --- | --- | --- | --- | --- | --- |\n| ADR-001 | X | ${adrStatus} | S01 | 2026-12-11 | x |\n`,
    );
    writeFileSync(
      join(dir, 'decision-log.md'),
      `${LOG_HEADER}\n| --- | --- | --- | --- | --- | --- | --- |\n${logRows.join('\n')}\n`,
    );
    return dir;
  };
  const row = (id: string, status: string): string =>
    `| ${id} | 2026-12-10 | T | ${status} | S01 | SRS | — |`;
  const errors = (dir: string): string[] =>
    lintAdrs(dir)
      .filter((f) => f.level === 'error')
      .map((f) => f.message);

  it('accepts a padded index header and a status change appended as a new row', () => {
    expect(errors(fixture([row('D-01', 'Proposed'), row('D-01', 'Accepted')]))).toEqual([]);
  });
  it('rejects a repeated row that does not change the status', () => {
    expect(errors(fixture([row('D-01', 'Accepted'), row('D-01', 'Accepted')]))).toEqual([
      'decision D-01 repeats status Accepted; a new row must change the status',
    ]);
  });
  it('blocks an Accepted ADR that cites a PLANNED spike', () => {
    expect(errors(fixture([row('D-01', 'Accepted')], 'Accepted')).join()).toContain(
      'has not started',
    );
    expect(errors(fixture([row('D-01', 'Accepted')], 'Accepted', 'IN_PROGRESS'))).toEqual([]);
  });
});

describe('db:check (S01-DR-028 g)', () => {
  it('accepts contiguous numbering and rejects gaps, duplicates and bad names', () => {
    expect(
      checkMigrationFiles(['0001_kernel_init.sql', '0002_runtime_runs.sql', 'README.md']),
    ).toEqual([]);
    expect(checkMigrationFiles(['0001_kernel_init.sql', '0003_kernel_x.sql'])).toHaveLength(1);
    expect(checkMigrationFiles(['0001_kernel_a.sql', '0001_kernel_b.sql'])).toHaveLength(1);
    expect(checkMigrationFiles(['0001_Kernel-Init.sql'])).toHaveLength(1);
  });
});

describe('forge guards (S01-DR-031, S01-DR-036)', () => {
  it('rejects secret-looking Forge env variables and open schemas', () => {
    expect(
      checkEnvSchema({ additionalProperties: false, properties: { POS_CP_BASE_URL: {} } }),
    ).toEqual([]);
    expect(
      checkEnvSchema({ additionalProperties: false, properties: { API_TOKEN: {} } }),
    ).toHaveLength(1);
    expect(checkEnvSchema({ properties: {} })).toHaveLength(1);
  });
  it('detects added scopes and egress and requires the label and a scope document', () => {
    const base = 'permissions:\n  scopes: [read:jira-work]\n';
    const head =
      'permissions:\n  scopes: [read:jira-work, write:jira-work]\n  external:\n    fetch:\n      backend: [https://x.example]\n';
    const added = addedPermissions(base, head);
    expect(added).toEqual([
      'scope:"write:jira-work"',
      'external.fetch.backend:"https://x.example"',
    ]);
    expect(addedPermissions(head, base)).toEqual([]);
    expect(scopeChangeAllowed(added, [], [])).toHaveLength(2);
    expect(scopeChangeAllowed(added, ['scope-change'], ['docs/integrations/scopes.md'])).toEqual(
      [],
    );
  });
});
