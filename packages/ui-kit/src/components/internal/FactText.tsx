import type { CSSProperties } from 'react';
import { token } from '@atlaskit/tokens';
import { useUiKitText } from '../../i18n/useUiKitText.js';
import { renderFact } from '../../selectors/renderFact.js';
import type { FactView } from '../../views/trace.js';
import { InlineMessage } from './InlineMessage.js';
import { InstantText } from './InstantText.js';
import { ProvenanceFields } from './ProvenanceFields.js';

const valueStyle: CSSProperties = {
  margin: token('space.0'),
  font: token('font.body'),
  color: token('color.text'),
};
const wrapperStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: token('space.050'),
};

/** A fact rendered per `renderFact` (design §5.7.2), with instants as `<time>`. */
export function FactText({
  fact,
  showProvenance = true,
}: {
  fact: FactView;
  showProvenance?: boolean;
}): React.JSX.Element {
  const { intl, rich } = useUiKitText();
  const presentation = renderFact(intl, fact);
  const instants = Object.fromEntries(
    Object.entries(presentation.message.instants).map(([name, instant]) => [
      name,
      <InstantText key={name} instant={instant} />,
    ]),
  );
  const text = rich(presentation.message.key, { ...presentation.message.values, ...instants });
  return (
    <div style={wrapperStyle} data-testid="pos-fact" data-pos-fact-state={presentation.state}>
      {presentation.icon === null ? (
        <p style={valueStyle} data-pos-tone={presentation.tone}>
          {text}
        </p>
      ) : (
        <InlineMessage tone={presentation.tone} icon={presentation.icon}>
          {text}
        </InlineMessage>
      )}
      {showProvenance && presentation.provenance !== null ? (
        <ProvenanceFields provenance={presentation.provenance} />
      ) : null}
    </div>
  );
}
