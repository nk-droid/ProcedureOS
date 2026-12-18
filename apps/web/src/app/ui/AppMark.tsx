/**
 * The ProcedureOS mark: a checklist with a tick on the accent square. The square takes the accent
 * colour from CSS (`.pos-mark`), so it follows light and dark mode; decorative only.
 */
export function AppMark({ size = 26 }: { size?: number }): React.JSX.Element {
  return (
    <span className="pos-mark" aria-hidden="true">
      <svg
        width={size * 0.58}
        height={size * 0.58}
        viewBox="0 0 16 16"
        fill="none"
        focusable="false"
      >
        <path
          className="pos-mark__glyph"
          d="M3 4h10M3 8h6M3 12h5M10.5 11l1.6 1.6 2.9-3.2"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

/** A gear, for the administration button in the top bar; decorative only. */
export function GearIcon(): React.JSX.Element {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g className="pos-icon-stroke" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1" />
      </g>
    </svg>
  );
}
