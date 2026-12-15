// Building blocks shared by the Pulse Summary and Operations views.
import { useState, useEffect, useMemo, useRef, useId } from 'react';

// ── Sparkline ─────────────────────────────────────────────────────────────────

export function Sparkline({ values, color = '#f47421' }) {
  const data = useMemo(() => {
    if (!values?.length) return null;
    const W = 72, H = 22, pad = 2;
    const max = Math.max(...values);
    const min = Math.min(...values);
    const range = max - min || 1;
    const xs = values.map((_, i) => pad + (i / (values.length - 1)) * (W - 2 * pad));
    const ys = values.map(v => H - pad - ((v - min) / range) * (H - 2 * pad));
    let path = `M ${xs[0].toFixed(1)} ${ys[0].toFixed(1)}`;
    for (let i = 1; i < values.length; i++) {
      const cx = ((xs[i] + xs[i - 1]) / 2).toFixed(1);
      path += ` C ${cx} ${ys[i - 1].toFixed(1)}, ${cx} ${ys[i].toFixed(1)}, ${xs[i].toFixed(1)} ${ys[i].toFixed(1)}`;
    }
    const area = path + ` L ${xs[xs.length - 1].toFixed(1)} ${H - pad} L ${xs[0].toFixed(1)} ${H - pad} Z`;
    return { path, area, lx: xs[xs.length - 1].toFixed(1), ly: ys[ys.length - 1].toFixed(1), W, H };
  }, [values]);

  if (!data) return null;
  const gid = `spk-${color.replace('#', '')}`;
  return (
    <svg width={data.W} height={data.H} className="pulse-spark" style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%"   stopColor={color} stopOpacity={0.18} />
          <stop offset="100%" stopColor={color} stopOpacity={0}    />
        </linearGradient>
      </defs>
      <path d={data.area} fill={`url(#${gid})`} />
      <path d={data.path} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx={data.lx} cy={data.ly} r="2.5" fill={color} />
    </svg>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

// `lowerIsBetter` flips the colour, not the arrow: waste going up is red.
export function ChangeTag({ pct, lowerIsBetter = false }) {
  if (pct == null) return null;
  const up = pct >= 0;
  const good = lowerIsBetter ? !up : up;
  return (
    // "vs prior period" spelled out here took most of a narrow tile and pushed
    // the tooltip marker onto a line of its own. The comparison is stated in
    // the tile's own tooltip and in the hover title, so the tag carries the
    // number alone.
    <span
      className={`pulse-kpi-change ${good ? 'up' : 'down'}`}
      title={`${up ? 'Up' : 'Down'} ${Math.abs(pct)}% against the previous period of the same length`}
    >
      {up ? '↑' : '↓'} {Math.abs(pct)}% <span className="pulse-kpi-change-vs">vs prior</span>
    </span>
  );
}

/**
 * The "what does this actually mean" marker next to a metric.
 *
 * Positioned against the viewport rather than its own parent. The KPI row
 * clips its children to get rounded corners on the grid, and a card can sit
 * inside a scrolling column, so a normally positioned popover would be cut in
 * half by whichever ancestor happens to clip first. Fixed coordinates taken at
 * open time avoid every one of those cases, and closing on scroll or resize
 * keeps the popover from drifting away from the marker it belongs to.
 *
 * Opens on hover, on keyboard focus, and on tap, because a dining director
 * reading this on a phone has no hover state.
 */
export function InfoTip({ label, text }) {
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const id = useId();

  const show = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(260, window.innerWidth - 24);
    setPos({
      width,
      // Centre on the marker, then pull back inside whichever edge it crosses.
      left: Math.min(Math.max(12, r.left + r.width / 2 - width / 2), window.innerWidth - width - 12),
      top: r.bottom + 8,
    });
  };

  const hide = () => setPos(null);

  useEffect(() => {
    if (!pos) return;
    const onKey = e => { if (e.key === 'Escape') hide(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', hide);
    // Capture phase, so scrolling any ancestor closes it, not only the page.
    window.addEventListener('scroll', hide, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', hide);
      window.removeEventListener('scroll', hide, true);
    };
  }, [pos]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="pulse-infotip-btn"
        aria-label={`What does ${label} mean?`}
        aria-expanded={pos != null}
        aria-describedby={pos ? id : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={() => (pos ? hide() : show())}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          <circle cx="6" cy="6" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M6 5.2v3.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="6" cy="3.5" r="0.75" fill="currentColor" />
        </svg>
      </button>
      {pos && (
        <span
          id={id}
          role="tooltip"
          className="pulse-infotip-pop"
          style={{ left: pos.left, top: pos.top, width: pos.width }}
        >
          {text}
        </span>
      )}
    </>
  );
}

export function KPICard({ label, tip, value, change, lowerIsBetter, note, sparkValues, sparkColor }) {
  return (
    <div className="pulse-kpi">
      <div className="pulse-kpi-top">
        <p className="pulse-kpi-label">
          {label}
          {tip && <InfoTip label={label} text={tip} />}
        </p>
      </div>
      {/* The change sits beside the number with "vs prior" spelled out: in the
          label row it squeezed the label onto two lines. */}
      <div className="pulse-kpi-value-row">
        <p className="pulse-kpi-value">{value ?? '—'}</p>
        {change != null && <ChangeTag pct={change} lowerIsBetter={lowerIsBetter} />}
      </div>
      {note && <p className="pulse-kpi-note">{note}</p>}
      {sparkValues && (
        <div className="pulse-kpi-spark-wrap">
          <Sparkline values={sparkValues} color={sparkColor ?? '#f47421'} />
        </div>
      )}
    </div>
  );
}

export function Card({ title, tip, children, onExport, className = '' }) {
  return (
    <div className={`pulse-card ${className}`}>
      <div className="pulse-card-header">
        <h2 className="pulse-card-title">
          {title}
          {tip && <InfoTip label={title} text={tip} />}
        </h2>
        {onExport && (
          <button className="pulse-export-btn" onClick={onExport}>
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
              <path d="M5.5 1v6M3.5 5l2 2 2-2M1 8.5v.5a1 1 0 001 1h7a1 1 0 001-1v-.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            CSV
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
