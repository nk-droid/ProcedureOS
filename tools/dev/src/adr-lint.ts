import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isMain, read, repoRoot, walk } from './lib/fs.js';
import { parseFrontMatter, parseTableAfterHeader } from './lib/frontmatter.js';
import { AdrFrontMatter, SpikeFrontMatter } from './schemas.js';
import type { SpikeFrontMatter as Spike } from './schemas.js';

/**
 * `pnpm adr:lint` (T01-015, S01-DR-052): validates ADR and spike front matter, the ADR index,
 * the decision log, supersession links and the ratification guard (an Accepted ADR may not cite a
 * spike that is still PLANNED or has a CONTRADICTED outcome without an addendum). Decision-log
 * status changes are appended as new rows with the same ID (S01-DR-053); the last row is current.
 */
export const INDEX_HEADER = '| ADR | Title | Status | Owner | Ratify by | File |';
export const LOG_HEADER = '| ID | Date | Title | Status | Owner | Source | Notes |';

export type Finding = { file: string; message: string; level: 'error' | 'warning' };

export function lintAdrs(adrDir: string): Finding[] {
  const findings: Finding[] = [];
  const error = (file: string, message: string): void => {
    findings.push({ file, message, level: 'error' });
  };
  const warn = (file: string, message: string): void => {
    findings.push({ file, message, level: 'warning' });
  };

  const spikes = new Map<string, { fm: Spike; body: string }>();
  for (const file of walk(join(adrDir, 'spikes'), /^SPK-\d{2}-.*\.md$/)) {
    const doc = parseFrontMatter(read(file));
    const parsed = SpikeFrontMatter.safeParse(doc?.data);
    if (!parsed.success || doc === null) {
      error(
        file,
        `invalid spike front matter: ${parsed.success ? 'missing' : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
      continue;
    }
    if (!basename(file).startsWith(`${parsed.data.id}-`))
      error(file, `file name does not match id ${parsed.data.id}`);
    spikes.set(parsed.data.id, { fm: parsed.data, body: doc.body });
  }

  const adrs = new Map<string, AdrFrontMatter & { file: string; body: string }>();
  for (const file of walk(adrDir, /^ADR-\d{3}-.*\.md$/)) {
    const doc = parseFrontMatter(read(file));
    const parsed = AdrFrontMatter.safeParse(doc?.data);
    if (!parsed.success || doc === null) {
      error(
        file,
        `invalid ADR front matter: ${parsed.success ? 'missing' : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
      continue;
    }
    const fm = parsed.data;
    if (!basename(file).startsWith(`${fm.id}-`))
      error(file, `file name does not match id ${fm.id}`);
    if (adrs.has(fm.id)) error(file, `duplicate ADR id ${fm.id}`);
    if (!doc.body.includes(`# ${fm.id}`))
      error(file, `body must start with "# ${fm.id} — <title>"`);
    adrs.set(fm.id, { ...fm, file, body: doc.body });
  }

  for (const adr of adrs.values()) {
    if (adr.supersedes !== undefined && adrs.get(adr.supersedes)?.supersededBy !== adr.id) {
      error(adr.file, `supersedes ${adr.supersedes} but that ADR lacks supersededBy: ${adr.id}`);
    }
    if (adr.status === 'Superseded' && adr.supersededBy === undefined) {
      error(adr.file, 'status Superseded requires supersededBy');
    }
    if (adr.status === 'Accepted' || adr.status === 'Amended') {
      for (const spikeId of adr.spikes) {
        const spike = spikes.get(spikeId);
        if (spike === undefined) {
          warn(adr.file, `cites ${spikeId} but no spike report exists`);
        } else if (spike.fm.status === 'PLANNED') {
          error(
            adr.file,
            `${adr.status} but cited ${spikeId} has not started (status PLANNED); keep the ADR Proposed until interim evidence exists`,
          );
        } else if (/\|\s*CONTRADICTED\s*\|/.test(spike.body) && !/^## Addend/m.test(adr.body)) {
          error(
            adr.file,
            `${spikeId} has CONTRADICTED outcomes; add an Addenda section or amend the ADR`,
          );
        }
      }
    }
  }

  const indexFile = join(adrDir, 'README.md');
  if (!existsSync(indexFile)) {
    error(indexFile, 'ADR index missing');
  } else {
    const rows = parseTableAfterHeader(read(indexFile), INDEX_HEADER);
    if (rows === null) {
      error(indexFile, `index table header must be exactly: ${INDEX_HEADER}`);
    } else {
      const listed = new Map(rows.map((r) => [r[0]?.replace(/[[\]]/g, '').trim() ?? '', r]));
      for (const adr of adrs.values()) {
        const row = listed.get(adr.id);
        if (row === undefined) error(indexFile, `index does not list ${adr.id}`);
        else {
          if (row[2] !== adr.status)
            error(
              indexFile,
              `${adr.id} status in index (${row[2] ?? ''}) differs from front matter (${adr.status})`,
            );
          if (row[3] !== adr.owner)
            error(
              indexFile,
              `${adr.id} owner in index (${row[3] ?? ''}) differs from front matter (${adr.owner})`,
            );
        }
      }
      for (const id of listed.keys())
        if (!adrs.has(id)) error(indexFile, `index lists ${id} but no ADR file exists`);
    }
  }

  const logFile = join(adrDir, 'decision-log.md');
  if (!existsSync(logFile)) {
    error(logFile, 'decision log missing');
  } else {
    const rows = parseTableAfterHeader(read(logFile), LOG_HEADER);
    if (rows === null) error(logFile, `decision-log table header must be exactly: ${LOG_HEADER}`);
    else {
      const ids = rows.map((r) => r[0] ?? '');
      // S01-DR-053: a status change is a new row with the same ID; the last row is current.
      // A repeated ID that does not change the status is a copy-paste error.
      const lastStatus = new Map<string, string>();
      for (const r of rows) {
        const id = r[0] ?? '';
        const status = r[3] ?? '';
        if (lastStatus.get(id) === status)
          error(
            logFile,
            `decision ${id} repeats status ${status}; a new row must change the status`,
          );
        lastStatus.set(id, status);
      }
      for (const id of new Set(ids)) {
        if (!/^(D-\d{2}|DL-\d{3}|PRG-DEC-\d+)$/.test(id))
          error(logFile, `invalid decision id "${id}"`);
      }
      for (const adr of adrs.values()) {
        for (const d of adr.decisions)
          if (!ids.includes(d)) warn(adr.file, `decision ${d} is not in the decision log`);
      }
    }
  }
  return findings;
}

function main(): number {
  const findings = lintAdrs(join(repoRoot, 'docs/ADR'));
  for (const f of findings)
    console.log(`${f.level.toUpperCase()} ${f.file.replace(`${repoRoot}/`, '')}: ${f.message}`);
  const errors = findings.filter((f) => f.level === 'error').length;
  console.log(
    `adr:lint: ${String(errors)} error(s), ${String(findings.length - errors)} warning(s)`,
  );
  return errors > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main());
