import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';

/** Section headings sit under the route's `<h1>` (design §6.4), so levels start at 2. */
export type HeadingLevel = 2 | 3 | 4 | 5 | 6;

const TAGS = { 2: 'h2', 3: 'h3', 4: 'h4', 5: 'h5', 6: 'h6' } as const;

const headingStyle: CSSProperties = {
  font: token('font.heading.xsmall'),
  color: token('color.text'),
  margin: token('space.0'),
};

export function SectionHeading({
  id,
  level = 2,
  children,
}: {
  id: string;
  level?: HeadingLevel | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const Tag = TAGS[level];
  return (
    <Tag id={id} style={headingStyle}>
      {children}
    </Tag>
  );
}
