import { useEffect } from 'react';
import { createPortal } from 'react-dom';

/* Every sheet and modal renders through this.
 *
 * Why a portal. The Loud pages (Today, Buddies, Feed, You) set `isolation: isolate` so their colour glows sit behind
 * the cards. That also makes each page its own stacking context, so a sheet rendered inside one can never rise above
 * the tab bar, whatever its z-index: the Add a buddy sheet sat under the tab bar (found 13 Dec 2026). Rendered into
 * <body>, a sheet stacks against the tab bar directly and wins.
 *
 * Escape closes the sheet when onClose is given. The keyboard lift for native lives in native.css and applies to every
 * [role="dialog"] and every *-overlay, so a new sheet gets it without being added to a list. */
export default function SheetPortal({ children, onClose }) {
  useEffect(() => {
    if (!onClose) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
}

/* The close button every sheet carries in its top right corner. 44pt, so it is easy to hit. */
export function SheetClose({ onClose, label = 'Close' }) {
  return (
    <button type="button" className="sheet-x" onClick={onClose} aria-label={label}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
        <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    </button>
  );
}
