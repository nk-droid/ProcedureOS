import { describe, expect, it } from 'vitest';
import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { UI_KIT_MESSAGES_EN } from '../i18n/messages.en.js';
import { STATUS_ICONS } from './statusIcons.js';
import {
  STATUS_DOMAIN_ENUMS,
  STATUS_DOMAINS,
  STATUS_TONES,
  TONE_ICONS,
  resolveStatus,
  statusDomainValues,
} from './statusTones.js';
import type { Tone } from './statusTones.js';

const TONES: readonly Tone[] = [
  'neutral',
  'information',
  'success',
  'warning',
  'danger',
  'discovery',
];
const messages: Readonly<Record<string, string>> = UI_KIT_MESSAGES_EN;

describe('status tone table', () => {
  const rows = STATUS_DOMAINS.flatMap((domain) =>
    statusDomainValues(domain).map((value) => ({ domain, value })),
  );

  it.each(rows)('$domain.$value has a tone, an icon and a message', ({ domain, value }) => {
    const status = resolveStatus(domain, value);
    expect(status.known).toBe(true);
    if (!status.known) return;
    expect(TONES).toContain(status.tone);
    expect(STATUS_ICONS[status.icon]).toBeTypeOf('function');
    expect(messages[status.messageKey]?.trim()).toBeTruthy();
  });

  it.each(STATUS_DOMAINS)('%s has no values outside its enum', (domain) => {
    expect(Object.keys(STATUS_TONES[domain]).sort()).toEqual(
      [...statusDomainValues(domain)].sort(),
    );
  });

  it('backs every domain except restriction with a canonical S00 §9 enum', () => {
    const proposed = STATUS_DOMAINS.filter((domain) => STATUS_DOMAIN_ENUMS[domain] === null);
    const canonical = STATUS_DOMAINS.flatMap((domain) => {
      const enumName = STATUS_DOMAIN_ENUMS[domain];
      return enumName === null ? [] : [enumName];
    });
    expect(proposed).toEqual(['restriction']);
    expect(canonical.every((enumName) => Object.hasOwn(CANONICAL_ENUMS, enumName))).toBe(true);
  });

  it('keeps execution and step completion neutral (DD-17-08, DEM-011)', () => {
    expect(STATUS_TONES.execution.COMPLETED.tone).toBe('neutral');
    expect(STATUS_TONES.step.COMPLETED.tone).toBe('neutral');
  });

  it('gives no status value the success tone; only the gated disposition is green (S17-AC-008)', () => {
    const green = rows.filter(
      ({ domain, value }) => resolveStatus(domain, value).tone === 'success',
    );
    expect(green).toEqual([]);
  });

  it('gives every incomplete coverage state the warning tone', () => {
    const tones = Object.fromEntries(
      CANONICAL_ENUMS.CoverageState.map((value) => [value, STATUS_TONES.coverage[value].tone]),
    );
    expect(tones).toEqual({
      COMPLETE_WITHIN_DECLARED_SCOPE: 'information',
      PARTIAL: 'warning',
      UNAVAILABLE: 'warning',
      ACCESS_LIMITED: 'warning',
      UNSUPPORTED: 'warning',
      UNKNOWN: 'warning',
    });
  });

  it('labels RETROSPECTIVE distinctly from SYNTHETIC', () => {
    const retrospective = STATUS_TONES.dataOrigin.RETROSPECTIVE;
    const synthetic = STATUS_TONES.dataOrigin.SYNTHETIC;
    expect(retrospective.icon).not.toBe(synthetic.icon);
    expect(retrospective.tone).not.toBe(synthetic.tone);
    expect(UI_KIT_MESSAGES_EN['pos.status.dataOrigin.RETROSPECTIVE']).not.toBe(
      UI_KIT_MESSAGES_EN['pos.status.dataOrigin.SYNTHETIC'],
    );
  });

  it('has a default icon for every tone', () => {
    for (const tone of TONES) expect(STATUS_ICONS[TONE_ICONS[tone]]).toBeTypeOf('function');
  });
});

describe('resolveStatus', () => {
  it('builds the message key from domain and value', () => {
    expect(resolveStatus('execution', 'COMPLETED')).toEqual({
      known: true,
      tone: 'neutral',
      icon: 'complete',
      messageKey: 'pos.status.execution.COMPLETED',
    });
  });

  it.each(['ARCHIVED_IN_FUTURE', '', 'completed', 'constructor', '__proto__', 'toString'])(
    'treats %j as unrecognized (E-21)',
    (value) => {
      expect(resolveStatus('execution', value)).toEqual({
        known: false,
        tone: 'neutral',
        icon: 'unknown',
      });
    },
  );
});

describe('ui-kit catalog', () => {
  it('has no message equal to "Verified" (BND-006)', () => {
    for (const text of Object.values(UI_KIT_MESSAGES_EN)) {
      expect(text.trim().toLowerCase()).not.toBe('verified');
    }
  });

  it('uses pos.<area>.<key> keys', () => {
    for (const key of Object.keys(UI_KIT_MESSAGES_EN)) {
      expect(key).toMatch(/^pos\.[a-zA-Z]+\.[A-Za-z0-9_.]+$/);
    }
  });
});
