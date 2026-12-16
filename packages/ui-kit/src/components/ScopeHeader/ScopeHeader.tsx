import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import CopyIcon from '@atlaskit/icon/core/copy';
import { cjsDefault } from '../../tokens/cjsDefault.js';
import type { QualificationSubjectKind } from '@procedureos/contracts';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { isRegionSettled } from '../../state/regionState.js';
import type { RegionState } from '../../state/regionState.js';
import type { QualificationScopeView, ScopeRef, Unresolved } from '../../views/qualification.js';
import { DescriptionList } from '../internal/DescriptionList.js';
import type { DescriptionItem } from '../internal/DescriptionList.js';
import { IconButton } from '../internal/IconButton.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';
import { TechnicalDetails } from '../internal/TechnicalDetails.js';

export type ScopeHeaderProps = {
  scope: QualificationScopeView | null;
  state: RegionState;
  /** Shows a copy button for the scope version ID inside "Technical details". */
  onCopyId?: (id: string) => void;
  headingLevel?: HeadingLevel;
};

const SUBJECT_KIND_KEYS: Readonly<Record<QualificationSubjectKind, UiKitMessageKey>> = {
  COMPONENT_REVISION: 'pos.qualification.subjectKind.COMPONENT_REVISION',
  COMPONENT_FAMILY: 'pos.qualification.subjectKind.COMPONENT_FAMILY',
  MANUFACTURING_PROCESS: 'pos.qualification.subjectKind.MANUFACTURING_PROCESS',
};

const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
};
const versionStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: token('space.050'),
};

/**
 * Qualification scope (design §2.4): supplier, supplier site, receiving plant and subject. A
 * dimension the resolver could not settle reads "Unresolved", never blank or a wildcard.
 */
export function ScopeHeader({
  scope,
  state,
  onCopyId,
  headingLevel,
}: ScopeHeaderProps): React.JSX.Element {
  const { t } = useUiKitText();
  const headingId = useId();

  const unresolved = (
    <InlineMessage tone="warning" icon="unknown">
      {t('pos.qualification.scope.unresolved')}
    </InlineMessage>
  );
  const dimension = (value: ScopeRef | Unresolved): ReactNode =>
    value === 'UNRESOLVED' ? unresolved : value.label;

  let body: ReactNode;
  if (state === 'LOADING') {
    body = (
      <InlineMessage tone="neutral" icon="pending">
        {t('pos.qualification.scope.loading')}
      </InlineMessage>
    );
  } else if (!isRegionSettled(state)) {
    body = (
      <InlineMessage tone="warning" icon="warning">
        {t('pos.qualification.scope.unavailable')}
      </InlineMessage>
    );
  } else if (scope === null) {
    body = (
      <InlineMessage tone="warning" icon="unknown">
        {t('pos.qualification.scope.none')}
      </InlineMessage>
    );
  } else {
    const kindKey = Object.hasOwn(SUBJECT_KIND_KEYS, scope.subjectKind)
      ? SUBJECT_KIND_KEYS[scope.subjectKind]
      : undefined;
    const items: DescriptionItem[] = [
      {
        key: 'supplier',
        term: t('pos.qualification.scope.supplier'),
        detail: scope.supplier.label,
      },
      {
        key: 'site',
        term: t('pos.qualification.scope.supplierSite'),
        detail: dimension(scope.supplierSite),
      },
      {
        key: 'plant',
        term: t('pos.qualification.scope.receivingPlant'),
        detail: dimension(scope.receivingPlant),
      },
      {
        key: 'kind',
        term: t('pos.qualification.scope.subjectKind'),
        detail:
          kindKey === undefined
            ? t('pos.status.unrecognized', { value: scope.subjectKind })
            : t(kindKey),
      },
      {
        key: 'subject',
        term: t('pos.qualification.scope.subject'),
        detail: dimension(scope.subject),
      },
    ];
    if (scope.subject !== 'UNRESOLVED' && scope.subject.revision !== undefined) {
      items.push({
        key: 'revision',
        term: t('pos.qualification.scope.subjectRevision'),
        detail: scope.subject.revision,
      });
    }
    body = (
      <>
        <DescriptionList items={items} testId="pos-scope-fields" />
        <TechnicalDetails>
          <DescriptionList
            items={[
              {
                key: 'version',
                term: t('pos.qualification.scope.version'),
                detail: (
                  <span style={versionStyle}>
                    <code>{scope.scopeVersionId}</code>
                    {onCopyId === undefined ? null : (
                      <IconButton
                        label={t('pos.qualification.scope.copyVersion')}
                        icon={cjsDefault(CopyIcon)}
                        onClick={() => {
                          onCopyId(scope.scopeVersionId);
                        }}
                      />
                    )}
                  </span>
                ),
              },
            ]}
          />
        </TechnicalDetails>
      </>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={state === 'LOADING'}
      style={sectionStyle}
      data-testid="pos-scope-header"
    >
      <SectionHeading id={headingId} level={headingLevel}>
        {t('pos.qualification.scope.heading')}
      </SectionHeading>
      {body}
    </section>
  );
}
