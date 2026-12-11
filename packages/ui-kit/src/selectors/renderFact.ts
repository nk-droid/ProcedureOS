import type { FactState, Instant } from '@procedureos/contracts';
import type { IntlShape } from 'react-intl';
import { formatInstant } from '../i18n/formatInstant.js';
import type { UiKitMessageKey } from '../i18n/messages.en.js';
import { formatMessageRef, formatStatusLabel, formatUiKitMessage } from '../i18n/useUiKitText.js';
import type { MessageValues } from '../i18n/useUiKitText.js';
import type { StatusIcon, Tone } from '../tokens/statusTones.js';
import type {
  FactProvenanceView,
  FactValueView,
  FactView,
  SourceCoverageView,
} from '../views/trace.js';

/** A ui-kit message whose `instants` render as `<time>` (or formatted text) by placeholder. */
export type PresentedMessage = {
  readonly key: UiKitMessageKey;
  readonly values: MessageValues;
  readonly instants: Readonly<Record<string, Instant>>;
};

export type FactPresentation = {
  readonly state: FactState | 'restricted';
  readonly tone: Tone;
  /** `null` for a known value: plain text, no status glyph. */
  readonly icon: StatusIcon | null;
  readonly message: PresentedMessage;
  /** Provenance chips; only a known value carries them. */
  readonly provenance: FactProvenanceView | null;
};

/** Flattens a presented message to text, formatting its instants inline. */
export function formatPresentedMessage(intl: IntlShape, presented: PresentedMessage): string {
  const instants = Object.fromEntries(
    Object.entries(presented.instants).map(([name, instant]) => [
      name,
      formatInstant(intl, instant, 'datetime'),
    ]),
  );
  return formatUiKitMessage(intl, presented.key, { ...presented.values, ...instants });
}

const message = (
  key: UiKitMessageKey,
  values: MessageValues = {},
  instants: Readonly<Record<string, Instant>> = {},
): PresentedMessage => ({ key, values, instants });

function knownValue(intl: IntlShape, value: FactValueView): PresentedMessage {
  switch (value.kind) {
    case 'TEXT':
      return message('pos.fact.value', { value: value.text });
    case 'MESSAGE':
      return message('pos.fact.value', { value: formatMessageRef(intl, value.message) });
    case 'NUMBER':
      return value.unit === undefined
        ? message('pos.fact.number', { value: value.value })
        : message('pos.fact.numberWithUnit', { value: value.value, unit: value.unit });
    case 'BOOLEAN':
      return message(value.value ? 'pos.fact.boolean.true' : 'pos.fact.boolean.false');
    case 'INSTANT':
      return message('pos.fact.instant', {}, { value: value.value });
  }
}

const provenanceOf = (fact: FactProvenanceView): FactProvenanceView => ({
  ...(fact.queryMethod === undefined ? {} : { queryMethod: fact.queryMethod }),
  ...(fact.verificationStatus === undefined ? {} : { verificationStatus: fact.verificationStatus }),
  ...(fact.provenanceClass === undefined ? {} : { provenanceClass: fact.provenanceClass }),
  ...(fact.accessContext === undefined ? {} : { accessContext: fact.accessContext }),
});

/**
 * Fact rendering (design §5.7.2, INV-05). Unknown, stale and conflicting facts are typed warnings
 * and never read as "none", "0", "false" or success; a restricted fact names only the role to
 * contact. A fact state from a newer server reads as unknown.
 */
export function renderFact(intl: IntlShape, fact: FactView): FactPresentation {
  if (fact.restricted) {
    return {
      state: 'restricted',
      tone: 'neutral',
      icon: 'locked',
      message:
        fact.contactRole === undefined
          ? message('pos.fact.restricted')
          : message('pos.fact.restrictedContact', { role: fact.contactRole.displayName }),
      provenance: null,
    };
  }
  const state: string = fact.state;
  switch (fact.state) {
    case 'known':
      return {
        state: 'known',
        tone: 'neutral',
        icon: null,
        message: knownValue(intl, fact.value),
        provenance: provenanceOf(fact),
      };
    case 'unknown':
      return {
        state: 'unknown',
        tone: 'warning',
        icon: 'unknown',
        message: message('pos.fact.unknown', {
          reason: formatMessageRef(intl, fact.unknownReason),
        }),
        provenance: null,
      };
    case 'stale':
      return {
        state: 'stale',
        tone: 'warning',
        icon: 'history',
        message: message('pos.fact.stale', {}, { checkedAt: fact.checkedAt }),
        provenance: null,
      };
    case 'conflict':
      return {
        state: 'conflict',
        tone: 'warning',
        icon: 'warning',
        message: message('pos.fact.conflict'),
        provenance: null,
      };
  }
  return {
    state: 'unknown',
    tone: 'warning',
    icon: 'unknown',
    message: message('pos.fact.unrecognized', { value: state }),
    provenance: null,
  };
}

export type ListEmptyPresentation = {
  readonly tone: Tone;
  readonly icon: StatusIcon;
  readonly text: string;
};

/**
 * Empty-list text (design §5.7.2, S17-DR-027): "None recorded" only inside a source's complete
 * declared scope, which is named; any other coverage, or none reported, is "Not established".
 */
export function listEmpty(
  intl: IntlShape,
  coverage: SourceCoverageView | undefined,
): ListEmptyPresentation {
  if (coverage === undefined) {
    return {
      tone: 'warning',
      icon: 'unknown',
      text: formatUiKitMessage(intl, 'pos.list.noCoverage'),
    };
  }
  if (coverage.state === 'COMPLETE_WITHIN_DECLARED_SCOPE') {
    return {
      tone: 'neutral',
      icon: 'information',
      text: formatUiKitMessage(intl, 'pos.list.noneRecordedWithin', {
        scope: formatMessageRef(intl, coverage.declaredScope),
      }),
    };
  }
  return {
    tone: 'warning',
    icon: 'warning',
    text: formatUiKitMessage(intl, 'pos.list.notEstablished', {
      state: formatStatusLabel(intl, 'coverage', coverage.state),
    }),
  };
}
