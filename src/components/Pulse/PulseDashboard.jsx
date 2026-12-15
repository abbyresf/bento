import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getPulseOverview, getMealAnalytics, getDietaryBreakdown,
  getPulseRatings, sendInvite, getInvites, revokeInvite, inviteStatus,
  getAdmins, setAdminActive, getAdminSuggestions, customRange, MAX_RANGE_DAYS,
} from '../../lib/pulseDb';
import SurveysCard from './SurveysCard';
import { InfoTip, KPICard, Card } from './PulseParts';
import PulseSummary, { CostSettings } from './PulseSummary';
import { DishDecisions, RarelyChosen, ProductionForecast, TrafficByHour } from './PulseOperations';
import {
  useFinanceSettings, dishDollars, totalDollars, dollars,
} from '../../lib/pulseFinance';
import './PulseDashboard.css';
import './PulseTheme.css';

const DIETARY_COLORS = {
  'Vegetarian':  '#f47421',
  'Gluten-free': '#77be3d',
  'Nut allergy': '#64a8d1',
  'Vegan':       '#a78bfa',
  'Kosher':      '#f59e0b',
  'Halal':       '#ec4899',
};
const IS_DEMO = typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('mock') === 'true';

const RANGES = [
  { label: '7 days',  value: 7  },
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
];

// ── Date range ────────────────────────────────────────────────────────────────

const pad2 = n => String(n).padStart(2, '0');
const toYmd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function shortDate(ymd, withYear) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}),
  });
}

// How the window reads in copy. `short` fills "…, last 30 days" and `in`
// fills "… in the last 30 days".
function periodOf(days, range) {
  if (!range) return { short: `last ${days} days`, in: `in the last ${days} days`, title: `Last ${days} Days`, end: null };
  const thisYear = String(new Date().getFullYear());
  const withYear = range.from.slice(0, 4) !== thisYear || range.to.slice(0, 4) !== thisYear;
  const label = range.from === range.to
    ? shortDate(range.from, withYear)
    : `${shortDate(range.from, withYear)} to ${shortDate(range.to, withYear)}`;
  return {
    short: label, in: range.from === range.to ? `on ${label}` : `from ${label}`, title: label,
    end: shortDate(range.to, withYear),
  };
}

// What the registered-student count is as of. Nothing for 7, 30 and 90 days,
// which end today. For a custom range, its last day, unless the count came
// from the browser fallback, which only knows today's.
function registeredSuffix(period, overview) {
  if (!period.end) return '';
  return overview?.registeredAsOfEnd ? ` by ${period.end}` : ' today';
}

// The Custom option in the range control. Opens a small panel with two date
// fields. Nothing reloads until Apply.
function CustomRange({ range, onApply }) {
  const [open, setOpen] = useState(false);
  const today = toYmd(new Date());
  const [from, setFrom] = useState(() => range?.from ?? (() => {
    const d = new Date(); d.setDate(d.getDate() - 13); return toYmd(d);
  })());
  const [to, setTo]     = useState(range?.to ?? today);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = e => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const onKey  = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const next = customRange(from, to);
  const error = !from || !to ? 'Pick both dates.'
    : from > to ? 'The start date is after the end date.'
    : !next ? `Pick a range of ${MAX_RANGE_DAYS} days or fewer.`
    : null;

  return (
    <div className="pulse-range-custom" ref={ref}>
      <button
        className={`pulse-range-tab${range ? ' active' : ''}`}
        aria-pressed={!!range}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          if (!open && range) { setFrom(range.from); setTo(range.to); }
          setOpen(o => !o);
        }}
      >
        {range ? periodOf(range.days, range).short : 'Custom'}
      </button>
      {open && (
        <div className="pulse-range-pop" role="dialog" aria-label="Custom date range">
          <div className="pulse-range-fields">
            <label className="pulse-range-field">
              <span>From</span>
              <input type="date" value={from} max={to || today} onChange={e => setFrom(e.target.value)} />
            </label>
            <label className="pulse-range-field">
              <span>To</span>
              <input type="date" value={to} min={from} max={today} onChange={e => setTo(e.target.value)} />
            </label>
          </div>
          {error
            ? <p className="pulse-range-error" role="alert">{error}</p>
            : <p className="pulse-range-hint">{next.days} {next.days === 1 ? 'day' : 'days'}, compared with the {next.days} before</p>}
          <div className="pulse-range-actions">
            <button className="pulse-range-cancel" onClick={() => setOpen(false)}>Cancel</button>
            <button
              className="pulse-range-apply"
              disabled={!!error}
              onClick={() => { onApply(next); setOpen(false); }}
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const VIEWS = [
  { id: 'summary',    label: 'Summary',    desc: 'What food left on plates costs, which dishes drive it, and how far to trust the numbers.' },
  { id: 'operations', label: 'Operations', desc: 'Dish decisions, expected plates and busiest hours for the dining team.' },
];

function dietaryColor(name) {
  return DIETARY_COLORS[name] ?? '#94a3b8';
}

function asOfLabel() {
  return new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// ── CSV export ────────────────────────────────────────────────────────────────

function downloadCSV(filename, rows) {
  if (!rows?.length) return;
  const headers = Object.keys(rows[0]);
  const lines = [
    headers.join(','),
    ...rows.map(r => headers.map(h => {
      const v = r[h] ?? '';
      return typeof v === 'string' && (v.includes(',') || v.includes('"'))
        ? `"${v.replace(/"/g, '""')}"` : v;
    }).join(',')),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function exportAll({ university, period, overview, engagement, mealSplit, topItems, dietary, waste, dayOfWeek, halls, finance }) {
  const date  = asOfLabel();
  const lines = [];
  lines.push(`Bento Pulse export, ${university}, as of ${date}, ${period.short}`, '');
  lines.push('=== AT A GLANCE ===', 'Metric,Value,Change vs Prior Period');
  if (overview) {
    lines.push(`Meals Confirmed,${overview.mealsThisPeriod},${overview.changeMeals != null ? overview.changeMeals + '%' : ''}`);
    lines.push(`Active Students,${overview.activeThisPeriod},${overview.changeActive != null ? overview.changeActive + '%' : ''}`);
    lines.push(`Registered Students${registeredSuffix(period, overview)},${overview.totalStudents},`);
  }
  if (waste?.eatenPct != null) {
    lines.push(`Plate Eaten,${waste.eatenPct}%,`);
    lines.push(`Servings Left Uneaten,${waste.wastedServings},`);
    lines.push(`Calories Left Uneaten,${waste.wastedCalories},`);
    lines.push(`Est. Food Cost Left Uneaten,${totalDollars(waste.allItems ?? waste.items, finance).toFixed(2)},estimate from category costs`);
    lines.push(`Plates Measured,${waste.platesMeasured} of ${waste.platesTotal},${waste.responseRate}%`);
  }
  lines.push('');
  if (waste?.items?.length) {
    lines.push('=== PLATE WASTE BY DISH ===', 'Item,Servings Taken,Avg Eaten,Servings Left,Calories Left,Est. Cost Left');
    waste.items.forEach(r => lines.push(`"${r.name}",${r.servings},${Math.round(r.avgEaten * 100)}%,${r.wastedServings},${r.wastedCalories},${dishDollars(r, finance).toFixed(2)}`));
    lines.push('');
  }
  if (halls?.length) {
    lines.push('=== BY DINING HALL ===', 'Hall,Meals Confirmed,Students,Plate Eaten');
    halls.forEach(r => lines.push(`${r.hall},${r.meals},${r.students},${r.eatenPct != null ? r.eatenPct + '%' : ''}`));
    lines.push('');
  }
  if (dayOfWeek?.length) {
    lines.push('=== BY DAY OF WEEK ===', 'Day,Total Meals,Average per Day');
    dayOfWeek.forEach(r => lines.push(`${r.day},${r.meals},${r.avgMeals}`));
    lines.push('');
  }
  if (engagement?.length) {
    lines.push('=== DAILY ENGAGEMENT ===', 'Date,Meals Confirmed,Students Active');
    engagement.forEach(r => lines.push(`${r.date},${r.meals},${r.users}`));
    lines.push('');
  }
  if (mealSplit?.length) {
    lines.push('=== MEAL TYPE SPLIT ===', 'Meal Type,Count');
    mealSplit.forEach(r => lines.push(`${r.name},${r.value}`));
    lines.push('');
  }
  if (topItems?.length) {
    lines.push('=== TOP ITEMS ===', 'Item,Times Selected');
    topItems.forEach(r => lines.push(`"${r.name}",${r.count}`));
    lines.push('');
  }
  if (dietary?.length) {
    lines.push('=== DIETARY NEEDS ===', 'Restriction,Student Count,Percentage');
    dietary.forEach(r => lines.push(`${r.name},${r.count},${r.pct}%`));
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url;
  a.download = `bento-pulse-${university}-${new Date().toISOString().split('T')[0]}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// Export offers the full data as a spreadsheet, or this view as a PDF to
// forward. The PDF is the browser's print dialog with a print stylesheet.
function ExportMenu({ disabled, onCSV, onPDF }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = e => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);
  const pick = fn => { setOpen(false); fn(); };
  return (
    <div className="pulse-export-wrap" ref={ref}>
      <button className="pulse-export-all-btn" disabled={disabled} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(o => !o)}>
        <svg width="14" height="14" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M6 1v7M3.5 5.5L6 8l2.5-2.5M1 9.5v.5a1 1 0 001 1h8a1 1 0 001-1v-.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Export
      </button>
      {open && (
        <div className="pulse-export-menu" role="menu">
          <button role="menuitem" autoFocus onClick={() => pick(onPDF)}>
            <b>PDF of this view</b><small>A clean page to forward or print.</small>
          </button>
          <button role="menuitem" onClick={() => pick(onCSV)}>
            <b>Spreadsheet (CSV)</b><small>Every figure for this date range.</small>
          </button>
        </div>
      )}
    </div>
  );
}

function InsightBanner({ insights }) {
  const [open, setOpen] = useState(true);
  if (!insights?.length) return null;
  // Hidden insights leave a one-line way back instead of vanishing until reload.
  if (!open) {
    return (
      <button type="button" className="pulse-insights-show" onClick={() => setOpen(true)}>
        Show {insights.length} insights
      </button>
    );
  }
  return (
    <div className="pulse-insights">
      <div className="pulse-insights-head">
        <span className="pulse-insights-label">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" style={{ flexShrink: 0 }}>
            <circle cx="6" cy="6" r="5.25" stroke="#f47421" strokeWidth="1.3" />
            <path d="M6 5v4M6 3.5v.5" stroke="#f47421" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
          Insights
        </span>
        <button className="pulse-insights-close" onClick={() => setOpen(false)} aria-label="Hide insights">✕</button>
      </div>
      <ul className="pulse-insights-list">
        {insights.map((text, i) => <li key={i}>{text}</li>)}
      </ul>
    </div>
  );
}

const FULL_DAY = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };

function generateInsights(overview, engagement, topItems, dietary, waste, dayOfWeek, halls, finance) {
  const insights = [];

  // Waste leads, because it is the only line here attached to a dollar figure.
  if (waste?.items?.length && waste.platesMeasured >= 10) {
    const worst = waste.items[0];
    insights.push(
      `"${worst.name}" is the most-left dish: students finished ${Math.round(worst.avgEaten * 100)}% ` +
      `of what they took, leaving about ${Math.round(worst.wastedServings).toLocaleString()} servings (about ${dollars(dishDollars(worst, finance))} in food cost).`
    );
    if (waste.eatenPct != null && waste.eatenPct < 80) {
      insights.push(`Students ate ${waste.eatenPct}% of what they served themselves. Roughly ${waste.wastedServings.toLocaleString()} servings went uneaten, about ${dollars(totalDollars(waste.allItems ?? waste.items, finance))} in food cost.`);
    }
  }

  if (dayOfWeek?.length) {
    const ranked = [...dayOfWeek].sort((a, b) => b.avgMeals - a.avgMeals);
    const [busiest] = ranked;
    const quietest  = ranked[ranked.length - 1];
    if (busiest.avgMeals > 0 && quietest.avgMeals > 0 && busiest.avgMeals >= quietest.avgMeals * 1.5) {
      const full = d => FULL_DAY[d] ?? d;
      insights.push(`${full(busiest.day)} is the busiest day, with ${(busiest.avgMeals / quietest.avgMeals).toFixed(1)} times the meals of ${full(quietest.day)}.`);
    }
  }

  if (halls?.length >= 2) {
    const withWaste = halls.filter(h => h.eatenPct != null && h.hall !== 'Unattributed');
    if (withWaste.length >= 2) {
      const best  = withWaste.reduce((a, b) => (b.eatenPct > a.eatenPct ? b : a));
      const worst = withWaste.reduce((a, b) => (b.eatenPct < a.eatenPct ? b : a));
      if (best.eatenPct - worst.eatenPct >= 8) {
        insights.push(`Plates are finished more often at ${best.hall} (${best.eatenPct}%) than at ${worst.hall} (${worst.eatenPct}%).`);
      }
    }
  }

  if (overview?.changeActive != null) {
    const p = overview.changeActive;
    if (p <= -10) insights.push(`Active students dropped ${Math.abs(p)}% compared to the prior period.`);
    else if (p >= 10) insights.push(`Active students are up ${p}% compared to the prior period.`);
  }
  if (overview?.changeMeals != null) {
    const p = overview.changeMeals;
    if (p <= -10) insights.push(`Meal confirmations fell ${Math.abs(p)}% this period. Engagement may be slipping.`);
    else if (p >= 10) insights.push(`Meal confirmations are up ${p}% this period.`);
  }
  if (topItems?.length) insights.push(`"${topItems[0].name}" is your most selected item with ${topItems[0].count} confirmations.`);
  if (dietary?.length) insights.push(`${dietary[0].pct}% of students have ${dietary[0].name.toLowerCase()} restrictions.`);
  if (engagement?.length >= 7) {
    const recent  = engagement.slice(-3).reduce((s, d) => s + d.meals, 0) / 3;
    const earlier = engagement.slice(0, 3).reduce((s, d) => s + d.meals, 0) / 3;
    if (earlier > 0) {
      const trend = Math.round(((recent - earlier) / earlier) * 100);
      if (trend <= -15) insights.push(`Daily confirmations have trended down ${Math.abs(trend)}% over this period.`);
      else if (trend >= 15) insights.push(`Daily confirmations have trended up ${trend}% over this period.`);
    }
  }
  if (!insights.length) insights.push('Engagement looks steady. No significant changes to flag this period.');

  // Capped because a banner of nine bullets is a wall of text, and the ones
  // worth reading are the waste and demand lines pushed on first.
  return insights.slice(0, 5);
}

// ── Invite modal ──────────────────────────────────────────────────────────────

/* Invite and manage admins.
 *
 * Rewritten because the old version sent two emails for every invite: this
 * modal called the Edge Function, which sent via Resend, and then sent a second
 * copy through EmailJS from the browser, reporting success from the EmailJS
 * result and ignoring the function's. One sender now, and the function says
 * why if it could not send rather than failing silently.
 *
 * Also adds what an invite list is expected to have: a real status per row,
 * resend, revoke, and a way to remove an admin who has left.
 */

const STATUS_LABEL = {
  pending:  'Pending',
  accepted: 'Accepted',
  revoked:  'Revoked',
  expired:  'Expired',
};

function InviteModal({ defaultUniversity, onClose }) {
  const [tab, setTab]           = useState('invites');
  const [email, setEmail]       = useState('');
  const [invites, setInvites]   = useState(null);
  const [admins, setAdmins]     = useState(null);
  const [busy, setBusy]         = useState(false);
  const [error, setError]       = useState(null);
  const [notice, setNotice]     = useState(null);
  const [copied, setCopied]     = useState(null);

  const load = useCallback(() => {
    getInvites().then(setInvites).catch(() => setInvites([]));
    getAdmins(defaultUniversity).then(setAdmins).catch(() => setAdmins([]));
  }, [defaultUniversity]);

  useEffect(() => { load(); }, [load]);

  const copy = (link) => {
    navigator.clipboard.writeText(link).then(() => {
      setCopied(link);
      setTimeout(() => setCopied(null), 2000);
    });
  };

  // Shared by create and resend, because the only difference is the payload.
  const send = async (payload, successText) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await sendInvite(payload);
      setNotice({
        text: result.emailSent
          ? successText
          : `Invite ready, but the email did not send${result.emailError ? ` (${result.emailError})` : ''}. Copy the link below.`,
        link: result.emailSent ? null : result.link,
      });
      setEmail('');
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = (e) => {
    e.preventDefault();
    send({ email: email.trim(), university: defaultUniversity }, `Invite sent to ${email.trim()}.`);
  };

  const handleRevoke = async (id) => {
    try { await revokeInvite(id); load(); }
    catch (err) { setError(err.message); }
  };

  const handleToggleAdmin = async (row) => {
    try { await setAdminActive(row.id, !row.is_active); load(); }
    catch (err) { setError(err.message); }
  };

  return (
    <div className="pulse-modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="pulse-modal">
        <div className="pulse-modal-header">
          <h2 className="pulse-modal-title">Team access</h2>
          <button className="pulse-modal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="pulse-modal-tabs">
          {['invites', 'admins'].map(k => (
            <button
              key={k}
              className={`pulse-modal-tab${tab === k ? ' active' : ''}`}
              onClick={() => setTab(k)}
            >
              {k === 'invites' ? 'Invites' : 'Admins'}
            </button>
          ))}
        </div>

        {error && <p className="pulse-invite-err">{error}</p>}
        {notice && (
          <div className="pulse-invite-newlink">
            <p className="pulse-invite-newlink-label">{notice.text}</p>
            {notice.link && (
              <div className="pulse-invite-link-row">
                <span className="pulse-invite-link-text">{notice.link}</span>
                <button className="pulse-invite-copy-btn" onClick={() => copy(notice.link)}>
                  {copied === notice.link ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'invites' && (
          <>
            <form onSubmit={handleCreate} className="pulse-invite-form">
              <div className="pulse-invite-row">
                <div className="pulse-invite-field">
                  <label htmlFor="invite-email">Email</label>
                  <input
                    id="invite-email"
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="admin@university.edu"
                    required
                  />
                </div>
                <div className="pulse-invite-field pulse-invite-field-sm">
                  <label htmlFor="invite-uni">University</label>
                  <input id="invite-uni" type="text" value={defaultUniversity} readOnly className="pulse-invite-readonly" />
                </div>
                <button type="submit" className="pulse-invite-submit" disabled={busy || !email.trim()}>
                  {busy ? '…' : 'Send'}
                </button>
              </div>
              <p className="pulse-invite-hint">
                The link expires in 7 days and works once. Someone who already has a
                Bento account keeps their existing password.
              </p>
            </form>

            <div className="pulse-invite-list">
              {invites === null && <p className="pulse-empty">Loading…</p>}
              {invites?.length === 0 && (
                <p className="pulse-empty">
                  No invites outstanding. Accepted invites appear under Admins.
                </p>
              )}
              {invites?.map(inv => {
                const status = inviteStatus(inv);
                return (
                  <div key={inv.id} className="pulse-invite-row-item">
                    <div className="pulse-invite-row-info">
                      <span className="pulse-invite-email">{inv.email}</span>
                      <span className="pulse-invite-uni">
                        {status === 'pending'
                          ? `expires ${new Date(inv.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
                          : inv.university}
                      </span>
                    </div>
                    <div className="pulse-invite-row-right">
                      <span className={`pulse-invite-status ${status}`}>{STATUS_LABEL[status]}</span>
                      {status === 'pending' && (
                        <>
                          <button
                            className="pulse-invite-copy-btn"
                            disabled={busy}
                            onClick={() => send({ inviteId: inv.id }, `Invite resent to ${inv.email}.`)}
                          >
                            Resend
                          </button>
                          <button className="pulse-invite-revoke-btn" onClick={() => handleRevoke(inv.id)}>
                            Revoke
                          </button>
                        </>
                      )}
                      {status === 'expired' && (
                        <button
                          className="pulse-invite-copy-btn"
                          disabled={busy}
                          onClick={() => send({ inviteId: inv.id }, `Invite resent to ${inv.email}.`)}
                        >
                          Resend
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {tab === 'admins' && (
          <div className="pulse-invite-list">
            {admins === null && <p className="pulse-empty">Loading…</p>}
            {admins?.length === 0 && <p className="pulse-empty">No admins yet.</p>}
            {admins?.map(row => (
              <div key={row.id} className="pulse-invite-row-item">
                <div className="pulse-invite-row-info">
                  <span className="pulse-invite-email">
                    {row.email}
                    {row.is_super_admin && <span className="pulse-admin-badge">Super admin</span>}
                    {row.is_self && <span className="pulse-admin-badge self">You</span>}
                  </span>
                  <span className="pulse-invite-uni">
                    joined {new Date(row.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    {' · '}
                    {row.last_sign_in_at
                      ? `last seen ${new Date(row.last_sign_in_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
                      : 'never signed in'}
                  </span>
                </div>
                <div className="pulse-invite-row-right">
                  <span className={`pulse-invite-status ${row.is_active ? 'accepted' : 'revoked'}`}>
                    {row.is_active ? 'Active' : 'Disabled'}
                  </span>
                  {/* Own row has no control: the database refuses it anyway, so
                      offering a button that always fails would be a lie. */}
                  {!row.is_self && (
                    <button className="pulse-invite-revoke-btn" onClick={() => handleToggleAdmin(row)}>
                      {row.is_active ? 'Disable' : 'Enable'}
                    </button>
                  )}
                </div>
              </div>
            ))}
            <p className="pulse-invite-hint">
              Disabling removes dashboard access immediately. You cannot disable
              your own account, so the last super admin cannot lock everyone out.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main dashboard ────────────────────────────────────────────────────────────

export default function PulseDashboard({ university, isSuperAdmin, onSignOut }) {
  const [days, setDays]               = useState(30);
  // Null for the 7, 30 and 90 day tabs. Set, it overrides `days`' window.
  const [range, setRange]             = useState(null);
  const period = periodOf(days, range);
  const rangeKey = range ? `${range.from}~${range.to}` : days;
  const [overview, setOverview]       = useState(null);
  const [analytics, setAnalytics]     = useState(null);
  const [dietary, setDietary]         = useState(null);
  // Derived from what was last loaded, so the effect below needs no setState
  // before its fetch. See the same pattern in CommunityTab.
  const [loadedKey, setLoadedKey]     = useState(null);
  const [showInvite, setShowInvite]   = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [ratings, setRatings]         = useState(null);
  const [finance, saveFinance, resetFinance] = useFinanceSettings(university);
  const [showCosts, setShowCosts]     = useState(false);
  // Summary is for leadership and opens first. Operations is the dining
  // team's working view: every card that was here before.
  const [view, setView]               = useState('summary');
  const currentView = VIEWS.find(v => v.id === view) ?? VIEWS[0];

  useEffect(() => { getPulseRatings(university).then(setRatings); }, [university]);

  const loading = loadedKey !== `${university}|${rangeKey}`;

  useEffect(() => {
    Promise.all([
      getPulseOverview(university, days, range),
      getMealAnalytics(university, days, range),
      getDietaryBreakdown(university),
      getAdminSuggestions(university, days, range),
    ]).then(([ov, an, diet, suggs]) => {
      setOverview(ov); setAnalytics(an); setDietary(diet);
      setSuggestions(suggs); setLoadedKey(`${university}|${rangeKey}`);
    });
    // rangeKey stands in for range: same dates, same fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [university, rangeKey]);

  const { engagement, mealSplit, topItems, waste, prevWaste, dayOfWeek, halls } = analytics ?? {};

  const insights = (!loading && overview)
    ? generateInsights(overview, engagement, topItems, dietary, waste, dayOfWeek, halls, finance)
    : [];

  const mealsSparkValues  = engagement?.map(d => d.meals);
  const usersSparkValues  = engagement?.map(d => d.users);
  const universityLabel   = university.charAt(0).toUpperCase() + university.slice(1);
  const exportData        = { university, period, overview, engagement, mealSplit, topItems, dietary, waste, dayOfWeek, halls, finance };
  // Measured plates only. Scaling to the whole campus would need a response
  // rate assumption, and this figure is meant to be defensible as stated.
  const costLeft          = waste ? totalDollars(waste.allItems ?? waste.items, finance) : null;

  // Share of registered students who confirmed at least one meal this period.
  // A raw active count means nothing without the denominator next to it.
  const participation = overview?.totalStudents > 0
    ? Math.round((overview.activeThisPeriod / overview.totalStudents) * 100)
    : null;

  return (
    <div className="pulse-dashboard">

      {/* ── Header ── */}
      <header className="pulse-header">
        <div className="pulse-topbar">
          <div className="pulse-header-brand">
            <img src="/bentopulse.png" alt="Bento Pulse" className="pulse-header-logo" />
            <span className="pulse-crumb-sep" aria-hidden="true">/</span>
            <span className="pulse-crumb">{universityLabel}</span>
          </div>
          <div className="pulse-header-right">
            {isSuperAdmin && (
              <button className="pulse-invite-btn" onClick={() => setShowInvite(true)}>Invite</button>
            )}
            <button className="pulse-signout-btn" onClick={onSignOut}>Sign out</button>
          </div>
        </div>
        <nav className="pulse-view-tabs" aria-label="Dashboard view">
          {VIEWS.map(v => (
            <button
              key={v.id}
              className={`pulse-view-tab${view === v.id ? ' active' : ''}`}
              aria-current={view === v.id ? 'page' : undefined}
              onClick={() => { setView(v.id); window.scrollTo({ top: 0 }); }}
            >
              {v.label}
            </button>
          ))}
        </nav>
      </header>

      {showInvite && <InviteModal defaultUniversity={university} onClose={() => setShowInvite(false)} />}
      {showCosts && (
        <CostSettings
          settings={finance}
          items={waste?.allItems ?? []}
          onSave={next => { saveFinance(next); setShowCosts(false); }}
          onReset={resetFinance}
          onClose={() => setShowCosts(false)}
        />
      )}

      <main className="pulse-main">
        {/* Page heading and the controls that change what is on the page. */}
        <div className="pulse-page-head">
          <div>
            <h1 className="pulse-page-title">{currentView.label}</h1>
            <p className="pulse-page-desc">{currentView.desc}</p>
          </div>
          <div className="pulse-toolbar">
            <span className="pulse-asof">Updated {asOfLabel()}<span className="pulse-print-only">, {period.short}</span></span>
            <div className="pulse-range-tabs" role="group" aria-label="Date range">
              {RANGES.map(r => (
                <button
                  key={r.value}
                  className={`pulse-range-tab${!range && days === r.value ? ' active' : ''}`}
                  aria-pressed={!range && days === r.value}
                  onClick={() => { setRange(null); setDays(r.value); }}
                >
                  {r.label}
                </button>
              ))}
              <CustomRange range={range} onApply={r => { setRange(r); setDays(r.days); }} />
            </div>
            <ExportMenu
              disabled={loading}
              onCSV={() => exportAll(exportData)}
              onPDF={() => window.print()}
            />
          </div>
        </div>

        {loading ? (
          <div className="pulse-loading">
            <div className="pulse-spinner" />
            <p>Loading data…</p>
          </div>
        ) : (
          <>
            {IS_DEMO && (
              <div className="pulse-demo-banner" role="status">
                <strong>Demo data.</strong> Figures on this screen are generated
                for demonstration and are not real students.
              </div>
            )}

            {view === 'summary' ? (
              <PulseSummary
                days={days}
                period={period}
                registeredNote={registeredSuffix(period, overview)}
                overview={overview}
                waste={waste}
                prevWaste={prevWaste}
                halls={halls}
                ratings={ratings}
                suggestions={suggestions}
                finance={finance}
                onEditCosts={() => setShowCosts(true)}
              />
            ) : (<>

            {/* ── KPI row ──
                Waste first, then reach. The dining team acts on what was eaten
                and what was left, so those lead. Meals confirmed and active
                students follow, because they say how far the waste figures
                reach, not what to cook. The registered count stays as the
                denominator under Active students so a figure drawn from a
                small share of students is read honestly. */}
            <div className="pulse-kpi-row">
              <KPICard
                label="Plate eaten"
                tip="Share of what students served themselves and then finished. Weighted by servings, so a half-eaten double portion counts twice as heavily as a half-eaten single."
                value={waste?.eatenPct != null ? `${waste.eatenPct}%` : '—'}
                note={waste?.platesMeasured
                  ? `${waste.platesMeasured.toLocaleString()} plates measured`
                  : 'no consumption data yet'}
              />
              <KPICard
                label="Servings left"
                tip="Food students took and then left uneaten, counted in servings. One serving is one standard portion as published on your menu. 10 servings left means the equivalent of 10 full portions went in the bin."
                value={waste?.wastedServings != null ? waste.wastedServings.toLocaleString() : '—'}
                note={costLeft > 0 ? `≈ ${dollars(costLeft)} in food cost` : null}
              />
              <KPICard
                label="Meals confirmed"
                tip="Plates students confirmed in this window. One confirmation per student per meal."
                value={overview?.mealsThisPeriod?.toLocaleString()}
                change={overview?.changeMeals}
                sparkValues={mealsSparkValues}
                sparkColor="#f47421"
              />
              <KPICard
                label="Active students"
                tip="Students who confirmed at least one meal in this window. The share below is out of students registered at your university by the end of the window. Deleted accounts are not counted, so for a past range the total can run slightly low."
                value={overview?.activeThisPeriod?.toLocaleString()}
                note={participation != null
                  ? `${participation}% of ${overview.totalStudents.toLocaleString()} registered${registeredSuffix(period, overview)}`
                  : null}
                change={overview?.changeActive}
                sparkValues={usersSparkValues}
                sparkColor="#1a2b3c"
              />
            </div>


            {/* ── Insights banner ── */}
            <InsightBanner insights={insights} />

            {/* ── Dish decisions ──
                Replaces Top Items, Plate Waste and Food Ratings: one table
                that puts takes, eaten share, rating and dollars side by side,
                and says what to do about each dish. */}
            <DishDecisions
              dishes={analytics?.dishes}
              menu={analytics?.menu}
              ratings={ratings}
              finance={finance}
              period={period}
              onEditCosts={() => setShowCosts(true)}
              onExport={rows => downloadCSV(
                `pulse-dishes-${university}.csv`,
                rows.map(r => ({
                  Dish: r.name,
                  Category: r.category,
                  'Servings Taken': Math.round(r.servings),
                  'Times On Menu': r.menu?.services ?? '',
                  'Picked': r.menu?.pickRate != null ? `${Math.round(r.menu.pickRate * 100)}%` : '',
                  'Eaten': r.eatenPct != null ? `${Math.round(r.eatenPct * 100)}%` : '',
                  'Rating': r.rating ? r.rating.avg.toFixed(1) : '',
                  'Est. Cost Left': r.dollars.toFixed(2),
                  Verdict: r.verdict.label,
                  Reason: r.verdict.reason,
                }))
              )}
            />

            <RarelyChosen menu={analytics?.menu} period={period} />

            {/* ── Planning ── replaces Demand by Day of Week and By Dining Hall. */}
            <ProductionForecast forecast={analytics?.forecast} finance={finance} days={days} period={period} />
            <TrafficByHour traffic={analytics?.traffic} period={period} />

            {/* ── Diets + student voice ── */}
            <div className="pulse-row">
              <Card
                title="Dietary needs"
                tip="Share of students with each restriction set in their Bento profile. A student with two restrictions appears under both."
                onExport={() => downloadCSV(
                  `pulse-dietary-${university}.csv`,
                  (dietary ?? []).map(r => ({ Restriction: r.name, 'Student Count': r.count, Percentage: `${r.pct}%` }))
                )}
              >
                {dietary?.length ? (
                  <div className="pulse-dietary-list">
                    {dietary.map(d => (
                      <div key={d.name} className="pulse-dietary-row">
                        <div className="pulse-dietary-label-row">
                          <span className="pulse-dietary-name">{d.name}</span>
                          <span className="pulse-dietary-pct">{d.pct}%</span>
                        </div>
                        <div className="pulse-dietary-track">
                          <div className="pulse-dietary-bar" style={{ width: `${d.pct}%`, background: dietaryColor(d.name) }} />
                        </div>
                        <span className="pulse-dietary-count">{d.count?.toLocaleString()} students</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="pulse-empty">No dietary data yet.</p>
                )}
              </Card>

              <Card title={`Student suggestions, ${period.short}`}
                tip="Written requests from students, ranked by how many others agreed with them.">
                {suggestions.length === 0 ? (
                  <p className="pulse-empty">No suggestions yet.</p>
                ) : (
                  <div className="pulse-suggestions-list">
                    {suggestions.map(s => (
                      <div key={s.id} className="pulse-suggestion-row">
                        <p className="pulse-suggestion-text">{s.content}</p>
                        <div className="pulse-suggestion-meta">
                          <span className="pulse-suggestion-emph">+{s.emphasize_count} agree</span>
                          {s.flag_count > 0 && <span className="pulse-suggestion-flag">{s.flag_count} flags</span>}
                          <span className="pulse-suggestion-time">
                            {new Date(s.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>

            {/* Asking is the other half of listening. Suggestions are what
                students volunteer; this is what dining services wants to know. */}
            <SurveysCard university={university} />
            </>)}
          </>
        )}
      </main>
    </div>
  );
}
