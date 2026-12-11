import type { CSSProperties, ReactNode } from 'react';
import { token } from '@atlaskit/tokens';

export type DescriptionItem = {
  readonly key: string;
  readonly term: string;
  readonly detail: ReactNode;
};

const listStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'max-content 1fr',
  columnGap: token('space.200'),
  rowGap: token('space.075'),
  alignItems: 'baseline',
  margin: token('space.0'),
  font: token('font.body'),
};
const termStyle: CSSProperties = {
  color: token('color.text.subtle'),
  fontWeight: token('font.weight.semibold'),
};
const detailStyle: CSSProperties = { margin: token('space.0'), color: token('color.text') };

/** Labelled fields as a `<dl>` of term/detail pairs. */
export function DescriptionList({
  items,
  testId,
}: {
  items: readonly DescriptionItem[];
  testId?: string;
}): React.JSX.Element {
  return (
    <dl style={listStyle} data-testid={testId}>
      {items.map((item) => [
        <dt key={`${item.key}-term`} style={termStyle}>
          {item.term}
        </dt>,
        <dd key={`${item.key}-detail`} style={detailStyle}>
          {item.detail}
        </dd>,
      ])}
    </dl>
  );
}
