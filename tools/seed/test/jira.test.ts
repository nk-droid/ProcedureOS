import { describe, expect, it } from 'vitest';
import { repoRoot } from '../src/paths.js';
import { buildJiraCsv } from '../src/jira/csv.js';
import { CSV_PATH, loadJiraContent, RECORDS_DIR } from '../src/jira/model.js';
import { validateContent, type ContentFiles } from '../src/validate/index.js';
import { loadContentFiles } from '../src/validate/load.js';

const files = loadContentFiles(repoRoot);
const content = loadJiraContent(files)!;
const record = (key: string) => content.records.find((r) => r.record.fixtureKey === key)!.record;
const edited = (path: string, edit: (t: string) => string): ContentFiles =>
  new Map([...files, [path, edit(files.get(path)!)]]);
const messages = (f: ContentFiles): string[] =>
  validateContent(f).map((i) => `${i.file}: ${i.message}`);
const NCR = `${RECORDS_DIR}/NCR-204.yaml`;

describe('Northstar Jira records and links (T19-016)', () => {
  it('authors exactly the R1 records of the demo story', () => {
    expect(content.records.map((r) => r.record.fixtureKey)).toEqual([
      'CAPA-88',
      'INSP-311',
      'NCR-204',
      'NCR-219',
      'NCR-226',
      'QR-100',
      'QR-101',
      'QR-102',
      'QR-103',
      'QR-104',
      'QR-105',
    ]);
  });

  it('QLF-010: CAPA-88 is Done in Jira while its effectiveness is unverified', () => {
    expect(record('CAPA-88')).toMatchObject({
      jiraStatus: 'Done',
      fields: { correctiveActionState: 'IMPLEMENTED', effectivenessState: 'PENDING_VERIFICATION' },
    });
    expect(content.links).toContainEqual({ from: 'NCR-204', type: 'Relates', to: 'CAPA-88' });
  });

  it('NCR-204 is open and linked to the exact site, part, revision, plant and lot', () => {
    expect(record('NCR-204').fields).toMatchObject({
      supplierId: 'SUP-ACME',
      supplierSiteId: 'SUP-ACME-SITE-01',
      receivingPlantId: 'NS-PLANT-01',
      componentId: 'BRK-17',
      componentRevision: 'C',
      batchIds: 'LOT-2611-047',
      dispositionState: 'OPEN',
      nonWaivable: 'false',
    });
    expect(content.links).toContainEqual({ from: 'QR-101', type: 'Relates', to: 'NCR-204' });
  });

  it('QR-105 reaches an identity-ambiguous finding (CONTEXT_REVIEW path)', () => {
    const ncr = record('NCR-226').fields;
    expect([ncr['supplierId'], ncr['supplierSiteId'], ncr['supplierDisplayText']]).toEqual([
      undefined,
      undefined,
      'Acme Industrial',
    ]);
    expect(content.links).toContainEqual({ from: 'QR-105', type: 'Relates', to: 'NCR-226' });
  });

  it('rejects inconsistent records', () => {
    const cases: [string, (t: string) => string, string][] = [
      [NCR, (t) => t.replace('pos-fx-ncr-204', 'pos-fx-ncr-205'), 'labels must be'],
      [NCR, (t) => t.replace(' (SYNTHETIC — Northstar demo)', ''), 'S19-DR-050'],
      [
        NCR,
        (t) => t.replace("supplierId: 'SUP-ACME'", "supplierId: 'SUP-ACMA'"),
        'does not belong to SUP-ACMA',
      ],
      [
        NCR,
        (t) => t.replace("componentRevision: 'C'", "componentRevision: 'D'"),
        'belongs to another site',
      ],
      [
        NCR,
        (t) => t.replace("dispositionState: 'OPEN'", "dispositionState: 'DONE'"),
        'is not one of',
      ],
      [
        NCR,
        (t) => t.replace("severity: 'MAJOR'", "effectivenessState: 'PENDING_VERIFICATION'"),
        'is not a NCR field',
      ],
      [
        `${RECORDS_DIR}/QR-104.yaml`,
        (t) => t.replace('SUP-ACME-SITE-02', 'SUP-ACME-SITE-01'),
        'must be SUP-ACME-SITE-02 (SCOPE-B)',
      ],
    ];
    for (const [path, edit, expected] of cases)
      expect(messages(edited(path, edit)).join('\n')).toContain(expected);
  });

  it('requires a file for every R1 record and none for deferred ones', () => {
    const without = new Map(files);
    without.delete(`${RECORDS_DIR}/NCR-219.yaml`);
    expect(messages(without)).toContain(`${RECORDS_DIR}: NCR-219 has no record file`);
    const extra = new Map(files);
    extra.set(
      `${RECORDS_DIR}/NCR-228.yaml`,
      files.get(NCR)!.replaceAll('NCR-204', 'NCR-228').replace('ncr-204', 'ncr-228'),
    );
    expect(messages(extra)).toContain(`${RECORDS_DIR}: NCR-228 is not in R1 (r1: false)`);
  });

  it('register queries return the expected records offline, and a moved finding breaks them', () => {
    expect(validateContent(files)).toEqual([]);
    const moved = edited(NCR, (t) =>
      t.replace("supplierSiteId: 'SUP-ACME-SITE-01'", "supplierSiteId: 'SUP-ACME-SITE-02'"),
    );
    expect(messages(moved)).toContain(
      'fixtures/manufacturing/jira/jql.yaml: QF-SCOPE-A: returns [INSP-311], expected [INSP-311 NCR-204]',
    );
  });

  it('the committed CSV matches the records and is quoted per RFC 4180', () => {
    expect(files.get(CSV_PATH)).toBe(buildJiraCsv(content));
    const stale = edited(`${RECORDS_DIR}/QR-100.yaml`, (t) =>
      t.replace("declaredCriticality: 'medium'", "declaredCriticality: 'high'"),
    );
    expect(messages(stale)).toContain(
      `${CSV_PATH}: out of date with the records; run \`pnpm seed jira-csv\``,
    );
    const csv = buildJiraCsv(content);
    const header = csv.split('\n')[0]!.split(',');
    for (const f of Object.values(content.profile.fields).filter((x) => x.required))
      expect(header).toContain(f.label);
    expect(csv).toContain('"Corrective action for NCR-204.');
    expect(csv).toMatch(/\nRoot Cause Hypothesis: Worn locating pin/);
  });
});
