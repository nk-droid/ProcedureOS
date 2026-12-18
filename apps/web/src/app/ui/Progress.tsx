import { useT } from '../i18n/Msg.js';

/*
 * Progress is always visible on a run (design rule 5). Both shapes are SVG or classes only: the
 * Custom UI CSP allows no inline style, so the arc length is an SVG attribute and each segment's
 * colour a class.
 */

export type ProgressRingProps = {
  readonly done: number;
  readonly total: number;
  /** Diameter in px (default 64). */
  readonly size?: number;
  /** Accessible label; defaults to "{done} of {total} done". */
  readonly label?: string;
  /** Leave the `done/total` out of the middle when the count is written beside the ring. */
  readonly hideValue?: boolean;
};

/** A ring in the accent colour with `done/total` in the middle (`role="img"`, labelled). */
export function ProgressRing({
  done,
  total,
  size = 64,
  label,
  hideValue = false,
}: ProgressRingProps): React.JSX.Element {
  const t = useT();
  const safeTotal = Math.max(total, 0);
  const safeDone = Math.min(Math.max(done, 0), safeTotal);
  const stroke = Math.round(size * 0.11);
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const arc = safeTotal === 0 ? 0 : (circumference * safeDone) / safeTotal;
  const centre = size / 2;
  const fraction = `${String(safeDone)}/${String(safeTotal)}`;
  return (
    <svg
      className="pos-ring"
      width={size}
      height={size}
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      role="img"
      aria-label={label ?? t('pos.ui.progress.label', { done: safeDone, total: safeTotal })}
      data-done={safeDone}
      data-total={safeTotal}
    >
      <circle
        className="pos-ring__track"
        cx={centre}
        cy={centre}
        r={radius}
        fill="none"
        strokeWidth={stroke}
      />
      {arc > 0 ? (
        <circle
          className="pos-ring__value"
          cx={centre}
          cy={centre}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${arc.toFixed(1)} ${circumference.toFixed(1)}`}
          transform={`rotate(-90 ${String(centre)} ${String(centre)})`}
        />
      ) : null}
      {hideValue ? null : (
        <text
          className="pos-ring__text"
          x={centre}
          y={centre}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={Math.round(size / 4)}
          aria-hidden="true"
        >
          {fraction}
        </text>
      )}
    </svg>
  );
}

/** A segment's state: accent when done, warning for the current one, danger when refused. */
export type ProgressSegmentState = 'done' | 'current' | 'refused' | 'todo';

export type ProgressSegmentsProps = {
  /** One entry per step, in order. */
  readonly segments: readonly ProgressSegmentState[];
  /** Accessible label; defaults to "{done} of {total} done". */
  readonly label?: string;
};

/** A row of equal bars, one per step (`.pos-segments__seg--<state>`). */
export function ProgressSegments({ segments, label }: ProgressSegmentsProps): React.JSX.Element {
  const t = useT();
  const done = segments.filter((state) => state === 'done').length;
  return (
    <span
      className="pos-segments"
      role="img"
      aria-label={label ?? t('pos.ui.progress.label', { done, total: segments.length })}
    >
      {segments.map((state, index) => (
        <span
          // Segments have no identity beyond their position.
          key={index}
          className={`pos-segments__seg pos-segments__seg--${state}`}
          data-state={state}
        />
      ))}
    </span>
  );
}
