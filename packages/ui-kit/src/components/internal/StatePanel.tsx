import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';
import { STATUS_ICONS } from '../../tokens/statusIcons.js';
import type { StatusIcon, Tone } from '../../tokens/statusTones.js';
import { TONE_COLORS } from '../../tokens/toneStyles.js';
import type { HeadingLevel } from './SectionHeading.js';

/**
 * Heading level of a state panel. `1` when the state is the whole page (a route that cannot
 * render); it then takes focus after navigation like any page `<h1>` (S17-DR-017).
 */
export type StateHeadingLevel = 1 | HeadingLevel;

/** Tones a state may take: states never use the success tone (S17-DR-027). */
export type StateTone = Extract<Tone, 'neutral' | 'information' | 'warning' | 'danger'>;

const TAGS = { 1: 'h1', 2: 'h2', 3: 'h3', 4: 'h4', 5: 'h5', 6: 'h6' } as const;

const headingStyle: CSSProperties = {
  margin: token('space.0'),
  font: token('font.heading.xsmall'),
  color: token('color.text'),
};
const contentStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
  flexGrow: 1,
  minWidth: token('space.0'),
};
const actionsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: token('space.100'),
  marginBlockStart: token('space.100'),
};
const iconStyle = (tone: StateTone): CSSProperties => ({
  display: 'inline-flex',
  flexShrink: 0,
  color: TONE_COLORS.subtle[tone].icon,
});

/*
 * A neutral state (empty, loading, not available) is a quiet card; a state that asks for attention
 * (information, warning, danger) is a tinted panel without a border, like a section message.
 */
function panelStyle(tone: StateTone): CSSProperties {
  const tinted = tone !== 'neutral';
  return {
    display: 'flex',
    gap: token('space.150'),
    alignItems: 'flex-start',
    boxSizing: 'border-box',
    maxWidth: '40rem',
    marginBlock: token('space.150'),
    padding: token('space.200'),
    borderWidth: token('border.width'),
    borderStyle: 'solid',
    borderColor: tinted ? 'transparent' : token('color.border'),
    borderRadius: token('radius.medium'),
    backgroundColor: tinted ? TONE_COLORS.subtle[tone].background : token('elevation.surface'),
    color: token('color.text'),
    font: token('font.body'),
  };
}

export type StatePanelProps = {
  readonly tone: StateTone;
  readonly icon: StatusIcon;
  readonly title: ReactNode;
  readonly headingLevel?: StateHeadingLevel | undefined;
  /** `alert` only for failures of something the user just did (design §2.4). */
  readonly role?: 'alert' | 'status' | undefined;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  /** After the actions: folded technical details. */
  readonly footer?: ReactNode;
  readonly testId: string;
  /** The region state this panel renders, for DOM assertions. */
  readonly state: string;
};

/** Layout shared by the state components: a labelled region with glyph, heading, text, actions. */
export function StatePanel({
  tone,
  icon,
  title,
  headingLevel = 2,
  role,
  actions,
  children,
  footer,
  testId,
  state,
}: StatePanelProps): React.JSX.Element {
  const headingId = useId();
  const Heading = TAGS[headingLevel];
  const Icon = STATUS_ICONS[icon];
  return (
    <section
      aria-labelledby={headingId}
      role={role}
      style={panelStyle(tone)}
      data-testid={testId}
      data-pos-state={state}
      data-pos-tone={tone}
    >
      <span style={iconStyle(tone)}>
        <Icon label="" />
      </span>
      <div style={contentStyle}>
        <Heading id={headingId} style={headingStyle} tabIndex={headingLevel === 1 ? -1 : undefined}>
          {title}
        </Heading>
        {children}
        {actions === undefined || actions === null ? null : (
          <div style={actionsStyle}>{actions}</div>
        )}
        {footer}
      </div>
    </section>
  );
}

/** A paragraph inside a state panel. */
export function StateText({ children }: { children: ReactNode }): React.JSX.Element {
  return <p style={{ margin: token('space.0') }}>{children}</p>;
}
