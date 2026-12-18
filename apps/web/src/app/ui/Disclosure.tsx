import type { ReactNode } from 'react';
import { Msg } from '../i18n/Msg.js';

/*
 * Folded detail (design rules 2 and 3): IDs, hashes and codes live behind "Technical details", and
 * reasoning longer than one help line behind "Why?". Native `<details>`, closed by default, so it
 * is keyboard operable without script.
 */

export type DisclosureProps = {
  readonly summary: ReactNode;
  readonly children: ReactNode;
  readonly testId?: string;
};

export function Disclosure({ summary, children, testId }: DisclosureProps): React.JSX.Element {
  return (
    <details className="pos-details" {...(testId === undefined ? {} : { 'data-testid': testId })}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

/** "Technical details": node ids, run and step ids, hashes, reason codes. */
export function TechnicalDetails({
  children,
  testId = 'technical-details',
}: {
  children: ReactNode;
  testId?: string;
}): React.JSX.Element {
  return (
    <Disclosure summary={<Msg id="pos.state.technicalDetails" />} testId={testId}>
      {children}
    </Disclosure>
  );
}

/** "Why?": the reasoning behind a one-line help text. */
export function WhyDisclosure({
  children,
  testId,
}: {
  children: ReactNode;
  testId?: string;
}): React.JSX.Element {
  return (
    <Disclosure summary={<Msg id="pos.ui.why" />} {...(testId === undefined ? {} : { testId })}>
      {children}
    </Disclosure>
  );
}
