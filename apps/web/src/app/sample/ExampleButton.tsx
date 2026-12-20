import { Msg } from '../i18n/Msg.js';
import { useSampleState } from './useSample.js';

/** Types example answers into a form of the sample workspace; nothing outside the sample. */
export function ExampleButton({
  onUse,
  disabled = false,
}: {
  onUse: () => void;
  disabled?: boolean;
}): React.JSX.Element | null {
  if (useSampleState().mode !== 'sample') return null;
  return (
    <p>
      <button
        type="button"
        className="pos-button"
        data-testid="sample-example"
        disabled={disabled}
        onClick={onUse}
      >
        <Msg id="pos.sample.example.use" />
      </button>
    </p>
  );
}
