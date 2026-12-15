/**
 * Pulse Summary: the leadership view.
 *
 * One screen, every number in dollars or tied to a decision. A COO reading it
 * should come away with three things: what food is costing in the bin, which
 * dishes drive it and what to change, and how far to trust the figures. The
 * trust part is not decoration. Every dollar here is an estimate from Bento
 * users' plates and Dining's own cost assumptions, and the page says so next
 * to the number rather than in a footnote.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { KPICard, Card, InfoTip } from './PulseParts';
import {
  CATEGORIES, SEMESTER_WEEKS, categorize, categoryOf, totalDollars, dishDollars,
  campusFactor, toSemester, topActions, EARLY_MIN_SERVINGS, hallDollars, pctChange, dollars, pounds,
} from '../../lib/pulseFinance';
import './PulseSummary.css';

const LBS_PER_MEAL = 1.2;   // USDA / Feeding America meal-equivalent

export default function PulseSummary({
  days, period, registeredNote = '', overview, waste, prevWaste, ratings, suggestions, finance, onEditCosts,
}) {
  const items     = useMemo(() => waste?.allItems ?? waste?.items ?? [], [waste]);
  const measured  = totalDollars(items, finance);
  const factor    = campusFactor(waste, finance, days);
  const campus    = factor ? measured * factor : null;
  const semester  = campus != null ? toSemester(campus, days) : null;

  // Compared per measured plate, not in total. More students using Bento
  // raises the total without anyone wasting more.
  const perPlate     = waste?.platesMeasured ? measured / waste.platesMeasured : null;
  const prevMeasured = totalDollars(prevWaste?.allItems ?? prevWaste?.items, finance);
  const prevPerPlate = prevWaste?.platesMeasured ? prevMeasured / prevWaste.platesMeasured : null;
  const change       = pctChange(perPlate, prevPerPlate);

  const actions = useMemo(
    () => topActions(items, ratings?.byName, finance),
    [items, ratings, finance],
  );
  const halls    = hallDollars(waste?.hallItems, finance);
  const hallMax  = halls[0]?.dollars || 1;
  const hallSum  = halls.reduce((s, h) => s + h.dollars, 0);

  const lbs          = (waste?.wastedServings ?? 0) * finance.lbsPerServing;
  const lbsSemester  = factor ? toSemester(lbs * factor, days) : null;
  const co2Semester  = lbsSemester != null ? lbsSemester * finance.co2PerLb : null;
  const mealsSemester = lbsSemester != null ? lbsSemester / LBS_PER_MEAL : null;

  const topRequest = [...(suggestions ?? [])]
    .sort((a, b) => (b.emphasize_count ?? 0) - (a.emphasize_count ?? 0))[0];
  const lowestRated = ratings?.bottom?.[0];

  if (!waste?.platesMeasured) {
    return (
      <div className="pulse-card pulse-sum-empty">
        <h2 className="pulse-card-title">No plate data yet</h2>
        <p>
          The Summary prices what students leave on their plates. It fills in once
          students start reporting how much of each meal they finished.
        </p>
      </div>
    );
  }

  return (
    <div className="pulse-sum">

      {/* ── The money row ── */}
      <div className="pulse-kpi-row">
        <KPICard
          label="Food cost left"
          tip="What students took and left uneaten, priced at your cost per serving for each dish's category. Measured plates only: Bento users who reported how much they finished. The change compares cost per measured plate with the previous period, so growth in Bento users does not read as more waste."
          value={dollars(measured)}
          change={change}
          lowerIsBetter
          note={`${waste.platesMeasured.toLocaleString()} measured plates, ${period.short}`}
        />
        <KPICard
          label="Campus-wide estimate"
          tip={`The measured figure scaled to every meal on campus: ${finance.mealsPerWeek.toLocaleString()} meals a week, an estimate until Dining shares swipe counts. Assumes students who do not use Bento waste at the same rate as those who do.`}
          value={dollars(campus)}
          note={`${period.short}, if all meals waste at this rate`}
        />
        <KPICard
          label="Semester pace"
          tip={`The campus-wide estimate carried across a ${SEMESTER_WEEKS}-week semester at the current daily rate.`}
          value={dollars(semester)}
          note={`campus-wide, ${SEMESTER_WEEKS} weeks`}
        />
        <KPICard
          label="Food eaten"
          tip="Share of what students served themselves and then finished, weighted by servings."
          value={waste.eatenPct != null ? `${waste.eatenPct}%` : '—'}
          note={waste.eatenPct != null ? `${100 - waste.eatenPct}% of every plate is left` : null}
        />
      </div>

      {/* ── What to change ── */}
      <Card
        title="Biggest costs this period"
        tip="The three dishes leaving the most money on plates, with the change Bento's data points to. The verdict reads two signals: how much of a portion students finish, and how they rate the dish."
      >
        {actions.length === 0 && (
          <p className="pulse-empty">
            No dish has enough plate reports yet to rank. Dishes appear here once
            students report on at least {EARLY_MIN_SERVINGS} servings of them.
          </p>
        )}
        <div className="pulse-sum-actions">
          {actions.map((a, i) => {
            const perSemester = factor ? toSemester(a.dollars * factor, days) : null;
            return (
              <article key={a.name} className="pulse-sum-action">
                <div className="pulse-sum-action-top">
                  <span className="pulse-sum-rank">{i + 1}</span>
                  <span className="pulse-sum-verdict">{a.verdict}</span>
                </div>
                <h3 className="pulse-sum-dish">{a.name}</h3>
                <p className="pulse-sum-detail">{a.detail}</p>
                <div className="pulse-sum-action-money">
                  <span className="pulse-sum-action-value">{dollars(perSemester)}</span>
                  <span className="pulse-sum-action-label">per semester, campus-wide est.</span>
                </div>
                <p className="pulse-sum-action-measured">
                  {dollars(a.dollars)} measured, {period.short}
                </p>
                {a.early && (
                  <p className="pulse-sum-action-early">
                    Early read: {Math.round(a.servings)} servings reported so far.
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </Card>

      <div className="pulse-row">
        {/* ── By hall ── */}
        <Card
          title="Food cost left, by hall"
          tip="Measured food cost left on plates at each hall this period. Plates not tied to a hall are left out."
        >
          <div className="pulse-sum-halls">
            {halls.map(h => (
              <div key={h.hall} className="pulse-sum-hall">
                <div className="pulse-sum-hall-top">
                  <span className="pulse-sum-hall-name">{h.hall}</span>
                  <span className="pulse-sum-hall-value">
                    {dollars(h.dollars)}
                    <span className="pulse-sum-hall-share">
                      {hallSum > 0 ? ` · ${Math.round((h.dollars / hallSum) * 100)}%` : ''}
                    </span>
                  </span>
                </div>
                <div className="pulse-sum-bar-track">
                  <div className="pulse-sum-bar" style={{ width: `${(h.dollars / hallMax) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Card>

        {/* ── Sustainability ── */}
        <Card
          title="Sustainability, per semester"
          tip={`Campus-wide estimates for a ${SEMESTER_WEEKS}-week semester. Weight assumes ${finance.lbsPerServing} lb per serving. Emissions use ${finance.co2PerLb} lb CO2e per lb of food wasted. Meals use ${LBS_PER_MEAL} lb per meal. Change the factors under Edit cost assumptions.`}
        >
          <div className="pulse-sum-eco">
            <div>
              <span className="pulse-sum-eco-value">{pounds(lbsSemester)}</span>
              <span className="pulse-sum-eco-label">food wasted</span>
            </div>
            <div>
              <span className="pulse-sum-eco-value">{pounds(co2Semester)}</span>
              <span className="pulse-sum-eco-label">CO2e emitted</span>
            </div>
            <div>
              <span className="pulse-sum-eco-value">
                {mealsSemester == null ? '—'
                  : mealsSemester >= 1e4 ? `${Math.round(mealsSemester / 1e3)}K`
                  : Math.round(mealsSemester).toLocaleString()}
              </span>
              <span className="pulse-sum-eco-label">meals' worth of food</span>
            </div>
          </div>
          <p className="pulse-sum-fine">
            Measured this period: {pounds(lbs)} from {waste.platesMeasured.toLocaleString()} plates.
          </p>
        </Card>
      </div>

      {/* ── Student satisfaction ── */}
      <Card
        title="What students say"
        tip="Average dish rating, weighted by number of ratings, across every dish with enough ratings to count. Plus the most-upvoted student request this period."
      >
        <div className="pulse-sum-voice">
          <div className="pulse-sum-voice-score">
            <span className="pulse-sum-eco-value">
              {ratings?.overall ? ratings.overall.avg.toFixed(1) : '—'}
              <span className="pulse-sum-out-of"> / 5</span>
            </span>
            <span className="pulse-sum-eco-label">
              {ratings?.overall
                ? `average dish rating, ${ratings.overall.count.toLocaleString()} ratings`
                : 'not enough ratings yet'}
            </span>
          </div>
          {lowestRated && (
            <div className="pulse-sum-voice-item">
              <span className="pulse-sum-voice-tag">Lowest rated</span>
              <p>{lowestRated.name}, {lowestRated.avg.toFixed(1)} of 5 from {lowestRated.count.toLocaleString()} ratings</p>
            </div>
          )}
          {topRequest && (
            <div className="pulse-sum-voice-item">
              <span className="pulse-sum-voice-tag">Top request</span>
              <p>“{topRequest.content}” <span className="pulse-sum-votes">{(topRequest.emphasize_count ?? 0).toLocaleString()} upvotes</span></p>
            </div>
          )}
        </div>
      </Card>

      {/* ── How far to trust this ── */}
      <section className="pulse-sum-coverage" aria-label="Data coverage">
        <div>
          <strong>{overview?.activeThisPeriod?.toLocaleString() ?? '—'}</strong> active students
          {overview?.totalStudents ? ` of ${overview.totalStudents.toLocaleString()} registered${registeredNote}` : ''}
        </div>
        <div>
          <strong>{waste.responseRate}%</strong> of plates measured
          ({waste.platesMeasured.toLocaleString()} of {waste.platesTotal.toLocaleString()})
        </div>
        <div>
          Campus estimate assumes <strong>{finance.mealsPerWeek.toLocaleString()}</strong> meals a week
        </div>
        <button type="button" className="pulse-link-btn" onClick={onEditCosts}>
          Edit cost assumptions
        </button>
      </section>
    </div>
  );
}

/**
 * Dining's cost assumptions. Category costs drive every dollar figure, meals
 * per week drives the campus estimate, and the two factors drive the
 * sustainability card. Dish overrides fix any dish the keyword sort got wrong.
 */
export function CostSettings({ settings, items, onSave, onReset, onClose }) {
  const [draft, setDraft] = useState(settings);
  const num = v => (v === '' ? '' : Number(v));
  const setCost = (id, v) => setDraft(d => ({ ...d, costs: { ...d.costs, [id]: num(v) } }));
  const setField = (k, v) => setDraft(d => ({ ...d, [k]: num(v) }));
  const setOverride = (name, cat) => setDraft(d => {
    const overrides = { ...d.overrides };
    if (cat === categorize(name)) delete overrides[name]; else overrides[name] = cat;
    return { ...d, overrides };
  });

  // Escape closes, and focus starts inside the dialog so keyboard users land in it.
  // onClose arrives as a new function each render, so it is read through a ref
  // and the effect runs once: re-running it would pull focus back on every keystroke.
  const dialogRef = useRef(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    dialogRef.current?.querySelector('input')?.focus();
    const onKey = e => { if (e.key === 'Escape') closeRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const valid = Object.values(draft.costs).every(c => Number.isFinite(c) && c >= 0)
    && draft.mealsPerWeek > 0 && draft.lbsPerServing > 0 && draft.co2PerLb >= 0;

  // The dishes that carry the most money, so a correction there matters.
  const dishes = [...items]
    .sort((a, b) => dishDollars(b, draft) - dishDollars(a, draft))
    .slice(0, 15);

  return (
    <div className="pulse-modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="pulse-modal pulse-costs" role="dialog" aria-modal="true" aria-labelledby="pulse-costs-title" ref={dialogRef}>
        <div className="pulse-modal-header">
          <h2 className="pulse-modal-title" id="pulse-costs-title">Cost assumptions</h2>
          <button className="pulse-modal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="pulse-sum-fine">
          Bento does not see your invoices. Every dollar figure in Pulse is servings left times
          these costs. Saved in this browser.
        </p>

        <fieldset className="pulse-costs-group">
          <legend>Food cost per serving</legend>
          {CATEGORIES.map(c => (
            <label key={c.id} className="pulse-costs-row">
              <span>{c.label}</span>
              <span className="pulse-costs-field">$
                <input type="number" min="0" step="0.05" value={draft.costs[c.id]}
                  onChange={e => setCost(c.id, e.target.value)} />
              </span>
            </label>
          ))}
        </fieldset>

        <fieldset className="pulse-costs-group">
          <legend>
            Campus and sustainability
            <InfoTip label="Campus and sustainability" text="Meals per week scales measured plates to the whole campus. Use Dining's swipe count when you have it. The weight and CO2 factors drive the sustainability card." />
          </legend>
          <label className="pulse-costs-row">
            <span>Meals served per week</span>
            <span className="pulse-costs-field">
              <input type="number" min="1" step="100" value={draft.mealsPerWeek}
                onChange={e => setField('mealsPerWeek', e.target.value)} />
            </span>
          </label>
          <label className="pulse-costs-row">
            <span>Pounds per serving</span>
            <span className="pulse-costs-field">
              <input type="number" min="0.05" step="0.05" value={draft.lbsPerServing}
                onChange={e => setField('lbsPerServing', e.target.value)} />
            </span>
          </label>
          <label className="pulse-costs-row">
            <span>lb CO2e per lb wasted</span>
            <span className="pulse-costs-field">
              <input type="number" min="0" step="0.1" value={draft.co2PerLb}
                onChange={e => setField('co2PerLb', e.target.value)} />
            </span>
          </label>
        </fieldset>

        {dishes.length > 0 && (
          <fieldset className="pulse-costs-group">
            <legend>Dish categories</legend>
            <p className="pulse-sum-fine">Bento sorts dishes by name. Correct any that landed in the wrong category.</p>
            {dishes.map(i => (
              <label key={i.name} className="pulse-costs-row">
                <span>{i.name}</span>
                <select value={categoryOf(i.name, draft)} onChange={e => setOverride(i.name, e.target.value)}>
                  {CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              </label>
            ))}
          </fieldset>
        )}

        <div className="pulse-costs-actions">
          <button type="button" className="pulse-link-btn" onClick={() => { onReset(); onClose(); }}>
            Reset to defaults
          </button>
          <button type="button" className="pulse-invite-btn" disabled={!valid} onClick={() => onSave(draft)}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
