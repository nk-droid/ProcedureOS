import { useId, useState } from 'react';
import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import ChevronDownIcon from '@atlaskit/icon/core/chevron-down';
import ChevronRightIcon from '@atlaskit/icon/core/chevron-right';
import { cjsDefault } from '../../tokens/cjsDefault.js';
import type { UiKitMessageKey } from '../../i18n/messages.en.js';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import type {
  ExplanationNodeKind,
  ExplanationNodeView,
  PermissionFilteredExplanationView,
  PermittedExplanationNodeView,
  RestrictedExplanationNodeView,
  TraceLinkView,
} from '../../views/trace.js';
import { FactText } from '../internal/FactText.js';
import { InlineMessage } from '../internal/InlineMessage.js';
import { InstantText } from '../internal/InstantText.js';
import { NavLink } from '../internal/NavLink.js';
import { ProvenanceFields } from '../internal/ProvenanceFields.js';
import { SectionHeading } from '../internal/SectionHeading.js';
import type { HeadingLevel } from '../internal/SectionHeading.js';
import { TechnicalDetails } from '../internal/TechnicalDetails.js';

const CHEVRON_DOWN = cjsDefault(ChevronDownIcon);
const CHEVRON_RIGHT = cjsDefault(ChevronRightIcon);

export type DecisionTraceProps = {
  explanation: PermissionFilteredExplanationView;
  /** 0 shows only the top-level nodes; 1 also opens their supporting nodes. */
  defaultExpandedDepth?: 0 | 1;
  onNavigate: (link: TraceLinkView) => void;
  headingLevel?: HeadingLevel;
};

const KIND_KEYS: Readonly<Record<ExplanationNodeKind, UiKitMessageKey>> = {
  FACT: 'pos.trace.kind.FACT',
  CLAUSE: 'pos.trace.kind.CLAUSE',
  RULE: 'pos.trace.kind.RULE',
  OBLIGATION: 'pos.trace.kind.OBLIGATION',
  EVIDENCE_ASSESSMENT: 'pos.trace.kind.EVIDENCE_ASSESSMENT',
  DECISION: 'pos.trace.kind.DECISION',
};

const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
};
const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.100'),
  margin: token('space.0'),
  padding: token('space.0'),
  listStyle: 'none',
};
const childListStyle: CSSProperties = {
  ...listStyle,
  marginBlockStart: token('space.100'),
  paddingInlineStart: token('space.200'),
  borderInlineStart: `${token('border.width')} solid ${token('color.border')}`,
};
const nodeStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
};
const headStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: token('space.050'),
  minHeight: token('space.300'),
  font: token('font.body'),
  color: token('color.text'),
  textAlign: 'start',
};
// Minimum 24×24 target (S17-DR-059); the browser focus ring is kept.
const toggleStyle: CSSProperties = {
  ...headStyle,
  padding: token('space.0'),
  borderStyle: 'none',
  backgroundColor: token('color.background.neutral.subtle'),
  cursor: 'pointer',
};
const leafHeadStyle: CSSProperties = {
  ...headStyle,
  paddingInlineStart: token('space.200'),
};
const kindStyle: CSSProperties = { fontWeight: token('font.weight.semibold') };
const detailStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
  paddingInlineStart: token('space.200'),
};
const metaStyle: CSSProperties = {
  margin: token('space.0'),
  font: token('font.body.small'),
  color: token('color.text.subtle'),
};

type TreeContext = {
  readonly idPrefix: string;
  readonly expanded: ReadonlySet<string>;
  readonly toggle: (path: string) => void;
  readonly onNavigate: (link: TraceLinkView) => void;
};

const isPermitted = (node: ExplanationNodeView): node is PermittedExplanationNodeView =>
  !node.restricted;

function initialExpanded(nodes: readonly ExplanationNodeView[], depth: 0 | 1): ReadonlySet<string> {
  if (depth === 0) return new Set();
  return new Set(
    nodes.flatMap((node, index) =>
      isPermitted(node) && (node.children?.length ?? 0) > 0 ? [String(index)] : [],
    ),
  );
}

function useKindLabel(): (kind: string) => string {
  const { t } = useUiKitText();
  return (kind) => {
    const table: Readonly<Record<string, UiKitMessageKey>> = KIND_KEYS;
    const key = Object.hasOwn(table, kind) ? table[kind] : undefined;
    return key === undefined ? t('pos.trace.kind.unrecognized', { value: kind }) : t(key);
  };
}

function RestrictedNode({ node }: { node: RestrictedExplanationNodeView }): React.JSX.Element {
  const { t } = useUiKitText();
  const kindLabel = useKindLabel();
  return (
    <li
      style={nodeStyle}
      data-testid="pos-trace-node"
      data-pos-kind={node.kind}
      data-pos-restricted="true"
    >
      <div style={leafHeadStyle}>
        <span style={kindStyle}>{t('pos.trace.kindPrefix', { kind: kindLabel(node.kind) })}</span>
      </div>
      <div style={detailStyle}>
        <InlineMessage tone="neutral" icon="locked">
          {node.contactRole === undefined
            ? t('pos.trace.restrictedNode')
            : t('pos.trace.restrictedNodeContact', { role: node.contactRole.displayName })}
        </InlineMessage>
      </div>
    </li>
  );
}

function PermittedNode({
  node,
  path,
  context,
}: {
  node: PermittedExplanationNodeView;
  path: string;
  context: TreeContext;
}): React.JSX.Element {
  const { t, ref, rich } = useUiKitText();
  const kindLabel = useKindLabel();
  const children = node.children ?? [];
  const childListId = `${context.idPrefix}-${path}`;
  const isExpanded = context.expanded.has(path);
  const label = (
    <span>
      <span style={kindStyle}>{t('pos.trace.kindPrefix', { kind: kindLabel(node.kind) })}</span>{' '}
      <span>{ref(node.text)}</span>
    </span>
  );
  const Chevron = isExpanded ? CHEVRON_DOWN : CHEVRON_RIGHT;

  return (
    <li
      style={nodeStyle}
      data-testid="pos-trace-node"
      data-pos-kind={node.kind}
      data-pos-restricted="false"
    >
      {children.length > 0 ? (
        <button
          type="button"
          style={toggleStyle}
          aria-expanded={isExpanded}
          aria-controls={childListId}
          onClick={() => {
            context.toggle(path);
          }}
        >
          <Chevron label="" size="small" />
          {label}
        </button>
      ) : (
        <div style={leafHeadStyle}>{label}</div>
      )}
      <div style={detailStyle}>
        {node.fact === undefined ? null : <FactText fact={node.fact} showProvenance={false} />}
        {node.sourceLink === undefined ? null : (
          <p style={metaStyle}>
            {rich('pos.trace.source', {
              link: <NavLink key="link" link={node.sourceLink} onNavigate={context.onNavigate} />,
            })}
          </p>
        )}
        {node.at === undefined ? null : (
          <p style={metaStyle}>
            {rich('pos.trace.asOf', { time: <InstantText key="time" instant={node.at} /> })}
          </p>
        )}
        <ProvenanceFields provenance={node} />
      </div>
      {children.length > 0 ? (
        <ul id={childListId} hidden={!isExpanded} style={childListStyle}>
          <TraceNodes nodes={children} parentPath={path} context={context} />
        </ul>
      ) : null}
    </li>
  );
}

function TraceNodes({
  nodes,
  parentPath,
  context,
}: {
  nodes: readonly ExplanationNodeView[];
  parentPath: string | null;
  context: TreeContext;
}): React.JSX.Element {
  return (
    <>
      {nodes.map((node, index) => {
        const path = parentPath === null ? String(index) : `${parentPath}-${String(index)}`;
        return isPermitted(node) ? (
          <PermittedNode key={path} node={node} path={path} context={context} />
        ) : (
          <RestrictedNode key={path} node={node} />
        );
      })}
    </>
  );
}

/**
 * "Show reasoning" (S17-DR-033): the chain fact → SOP clause → rule → obligation → evidence
 * assessment → decision as nested disclosure lists. Restricted nodes are placeholders naming the
 * role to contact (CDR-014); with no permitted node at all, only an action-oriented message shows.
 */
export function DecisionTrace({
  explanation,
  defaultExpandedDepth = 1,
  onNavigate,
  headingLevel,
}: DecisionTraceProps): React.JSX.Element {
  const { t, rich, intl } = useUiKitText();
  const headingId = useId();
  const idPrefix = useId();
  const [expanded, setExpanded] = useState(() =>
    initialExpanded(explanation.nodes, defaultExpandedDepth),
  );
  const context: TreeContext = {
    idPrefix,
    expanded,
    onNavigate,
    toggle: (path) => {
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(path)) next.add(path);
        return next;
      });
    },
  };
  const permitted = explanation.nodes.some(isPermitted);

  if (!permitted) {
    const roles = [
      ...new Set(
        explanation.nodes.flatMap((node) =>
          node.restricted && node.contactRole !== undefined ? [node.contactRole.displayName] : [],
        ),
      ),
    ];
    return (
      <section aria-labelledby={headingId} style={sectionStyle} data-testid="pos-decision-trace">
        <SectionHeading id={headingId} level={headingLevel}>
          {t('pos.trace.heading')}
        </SectionHeading>
        <InlineMessage tone="neutral" icon="locked" testId="pos-trace-no-access">
          {roles.length === 0
            ? t('pos.trace.noPermittedNodes')
            : t('pos.trace.noPermittedNodesContact', {
                roles: intl.formatList(roles, { type: 'disjunction' }),
              })}
        </InlineMessage>
      </section>
    );
  }

  return (
    <section aria-labelledby={headingId} style={sectionStyle} data-testid="pos-decision-trace">
      <SectionHeading id={headingId} level={headingLevel}>
        {t('pos.trace.heading')}
      </SectionHeading>
      <ul style={listStyle}>
        <TraceNodes nodes={explanation.nodes} parentPath={null} context={context} />
      </ul>
      <p style={metaStyle}>
        {rich('pos.trace.evaluatedAt', {
          time: <InstantText key="time" instant={explanation.evaluatedAt} />,
        })}
      </p>
      <TechnicalDetails>
        <p style={metaStyle}>{t('pos.trace.decisionId', { id: explanation.decisionId })}</p>
        <p style={metaStyle}>
          {t('pos.trace.decisionRevision', { revision: explanation.decisionRevision })}
        </p>
        <p style={metaStyle}>
          {t('pos.trace.obligationRevision', { revision: explanation.obligationRevision })}
        </p>
      </TechnicalDetails>
    </section>
  );
}
