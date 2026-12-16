import { Msg } from '../../app/i18n/Msg.js';
import { LABEL_SEP, SCOPE_DIMENSIONS } from './scope.js';
import type { ScopeValues } from './scope.js';

/**
 * The scope a run covers (supplier, site, plant, component and revision), as one compact line. A
 * dimension without a known value is left out, and a run with none says so: the chip never
 * implies a wider scope than the run has.
 */
export function ScopeChip({ values }: { values: ScopeValues }): React.JSX.Element {
  const shown = SCOPE_DIMENSIONS.filter((dimension) => values[dimension.name] !== undefined);
  if (shown.length === 0) {
    return (
      <span className="pos-chip" data-testid="scope-chip" data-scope="none">
        <Msg id="pos.issuePanel.scope.unavailable" />
      </span>
    );
  }
  return (
    <ul className="pos-chip-list" data-testid="scope-chip" aria-label="Scope">
      {shown.map((dimension) => (
        <li key={dimension.name} className="pos-chip">
          <Msg id={dimension.label} />
          {LABEL_SEP}
          <strong>{values[dimension.name]}</strong>
        </li>
      ))}
    </ul>
  );
}
