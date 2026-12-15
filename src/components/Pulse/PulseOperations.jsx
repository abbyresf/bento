/**
 * Pulse Operations: the dining team's working cards.
 *
 * Each card answers a question a dining director acts on during the week:
 * which dishes to cut, fix or keep, how many plates to plan for, and when
 * each hall is busiest. Dollar figures use the same cost assumptions as the
 * Summary, so the two views always agree.
 */
import { useMemo, useState } from 'react';
import { Card } from './PulseParts';
import {
  aggregateDishes, aggregateMenu, isRarelyChosen, RARELY, dishVerdict, dishDollars,
  categoryOf, CATEGORIES, dollars,
} from '../../lib/pulseFinance';
import './PulseOperations.css';

const MEALS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner']];
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map(c => [c.id, c.label]));
const TOP_DISHES = 10;
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function hallsIn(records) {
  return [...new Set((records ?? []).map(r => r.hall))]
    .filter(h => h && h !== 'Unattributed')
    .sort();
}

function Pills({ value, options, onChange, label }) {
  return (
    <div className="pulse-ops-pills" role="group" aria-label={label}>
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          className={`pulse-ops-pill${value === id ? ' active' : ''}`}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

// ── Dish decisions ───────────────────────────────────────────────────────────

export function DishDecisions({ dishes, menu, ratings, finance, period, onEditCosts, onExport }) {
  const [hall, setHall] = useState('all');
  const [meal, setMeal] = useState('all');
  const [verdict, setVerdict] = useState('all');
  const [query, setQuery] = useState('');
  const halls = hallsIn(dishes);

  const rows = useMemo(() => {
    const menuBy = aggregateMenu(menu, { hall, meal });
    return aggregateDishes(dishes, { hall, meal })
      .map(d => {
        const rating = ratings?.byName?.[d.name] ?? null;
        const m = menuBy?.[d.name] ?? null;
        return {
          ...d, rating, menu: m,
          verdict: dishVerdict(d, rating, m),
          dollars: dishDollars(d, finance),
          category: categoryOf(d.name, finance),
        };
      })
      .sort((a, b) => b.dollars - a.dollars || b.servings - a.servings);
  }, [dishes, menu, ratings, finance, hall, meal]);

  const counts = rows.reduce((c, r) => ({ ...c, [r.verdict.id]: (c[r.verdict.id] ?? 0) + 1 }), {});
  const filtered = verdict === 'all' ? rows : rows.filter(r => r.verdict.id === verdict);

  // A campus menu has hundreds of dishes. By default show the ten that matter
  // most: dishes with a verdict first, by cost left, then too-few-reports ones
  // only if fewer than ten have a verdict. Search reaches every dish.
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const shown = searching
    ? filtered.filter(r => r.name.toLowerCase().includes(q))
    : [...filtered]
        .sort((a, b) => (a.verdict.id === 'thin') - (b.verdict.id === 'thin'))
        .slice(0, TOP_DISHES);
  const totalShown = shown.reduce((s, r) => s + r.dollars, 0);

  return (
    <Card
      title={`Dish decisions, ${period.short}`}
      tip="The ten dishes leaving the most food cost on plates. Search to see any other dish. Picked is the share of plates at that hall and meal that included the dish on days it was served. Cut: rated under 2.75 and most of it left, or served often and picked by under 5%. Fix: students leave 30% or more, or rate it under 3. Keep: finished and rated fairly. Dishes with fewer than 10 reported servings get no verdict."
      onExport={() => onExport(searching ? shown : filtered)}
    >
      <div className="pulse-ops-search">
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={`Search all ${rows.length} dishes`}
          aria-label="Search dishes"
        />
      </div>
      <div className="pulse-ops-filters">
        <Pills label="Hall" value={hall} onChange={setHall}
          options={[['all', 'All halls'], ...halls.map(h => [h, h])]} />
        <Pills label="Meal" value={meal} onChange={setMeal}
          options={[['all', 'All meals'], ...MEALS]} />
        <Pills label="Verdict" value={verdict} onChange={setVerdict}
          options={[
            ['all', `All ${rows.length}`],
            ['cut', `Cut ${counts.cut ?? 0}`],
            ['fix', `Fix ${counts.fix ?? 0}`],
            ['keep', `Keep ${counts.keep ?? 0}`],
          ]} />
      </div>

      {shown.length === 0 ? (
        <p className="pulse-empty">
          {searching ? `No dish matches "${query.trim()}" with these filters.` : 'No dishes match these filters.'}
        </p>
      ) : (
        <div className="pulse-ops-table" role="table" aria-label="Dish decisions">
          {/* Each column says what its number counts, so no figure needs a
              tooltip to be read. Verdict and cost lead because they are the
              decision; the inputs behind it follow, lightest last. */}
          <div className="pulse-ops-tr pulse-ops-th" role="row">
            <span role="columnheader">Dish</span>
            <span role="columnheader">Verdict</span>
            <span role="columnheader" className="is-num">Cost left<small>on plates</small></span>
            <span role="columnheader">Eaten<small>of each portion</small></span>
            <span role="columnheader" className="is-num">Rating<small>out of 5</small></span>
            <span role="columnheader" className="is-num">Picked<small>of plates</small></span>
            <span role="columnheader" className="is-num">Served<small>servings</small></span>
          </div>
          {shown.map(r => {
            const eaten = r.eatenPct != null ? Math.round(r.eatenPct * 100) : null;
            const level = eaten == null ? '' : eaten >= 80 ? 'is-good' : eaten >= 65 ? 'is-mid' : 'is-low';
            return (
              <div key={r.name} className="pulse-ops-tr" role="row">
                <span role="cell" className="pulse-ops-dish" title={CATEGORY_LABEL[r.category]}>
                  {r.name}
                  <small>{r.verdict.advice ?? r.verdict.reason}</small>
                </span>
                <span role="cell">
                  <span className={`pulse-ops-verdict ${r.verdict.id}`} title={r.verdict.reason}>{r.verdict.label}</span>
                </span>
                <span role="cell" className="pulse-ops-num pulse-ops-money">{dollars(r.dollars)}</span>
                <span role="cell">
                  {eaten != null ? (
                    <span className={`pulse-ops-eaten ${level}`}>
                      <span className="pulse-ops-eaten-pct">{eaten}%</span>
                      <span className="pulse-ops-eaten-track" aria-hidden="true">
                        <span className="pulse-ops-eaten-bar" style={{ width: `${eaten}%` }} />
                      </span>
                    </span>
                  ) : <span className="pulse-ops-none">No reports</span>}
                </span>
                <span role="cell" className="pulse-ops-num">{r.rating ? r.rating.avg.toFixed(1) : <span className="pulse-ops-none">None</span>}</span>
                <span role="cell" className="pulse-ops-num"
                  title={r.menu ? `Picked on ${r.menu.picks.toLocaleString()} of ${r.menu.plates.toLocaleString()} plates. On the menu ${r.menu.services} times, counting each hall, meal and day once.` : 'Not in the menu log yet'}>
                  {r.menu?.pickRate != null ? `${Math.round(r.menu.pickRate * 100)}%` : '—'}
                </span>
                <span role="cell" className="pulse-ops-num pulse-ops-quiet">{Math.round(r.servings).toLocaleString()}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="pulse-ops-foot">
        <span>
          {searching
            ? `${shown.length} of ${filtered.length} dishes match. ${dollars(totalShown)} left on measured plates.`
            : filtered.length > shown.length
              ? `Top ${shown.length} of ${filtered.length} dishes by cost left: ${dollars(totalShown)} on measured plates. Search to see the rest.`
              : `${dollars(totalShown)} left on measured plates across ${shown.length} dishes.`}
        </span>
        <button type="button" className="pulse-link-btn" onClick={onEditCosts}>Edit cost assumptions</button>
      </div>
    </Card>
  );
}

// ── Often served, rarely chosen ──────────────────────────────────────────────

export function RarelyChosen({ menu, period }) {
  const rows = useMemo(() => {
    if (!menu) return null;
    // Judged per hall, since a dish can be a staple at one hall and ignored at
    // another, then grouped per dish so each name appears once with its halls.
    const byName = {};
    for (const hall of hallsIn(menu)) {
      for (const m of Object.values(aggregateMenu(menu, { hall }))) {
        if (!isRarelyChosen(m)) continue;
        const e = byName[m.name] ??= { name: m.name, halls: [], services: 0, plates: 0, picks: 0 };
        e.halls.push(hall);
        e.services += m.services;
        e.plates += m.plates;
        e.picks += m.picks;
      }
    }
    return Object.values(byName)
      .map(e => ({ ...e, pickRate: e.picks / e.plates }))
      .sort((a, b) => b.services - a.services || a.pickRate - b.pickRate);
  }, [menu]);

  return (
    <Card
      title="Often served, rarely chosen"
      tip={`Dishes on the menu at least ${RARELY.services} times ${period.in} that fewer than ${RARELY.rate * 100}% of plates at that hall and meal included. Students rarely take them, so they barely show up as plate waste, but the kitchen still cooks them. This is the likeliest overproduction.`}
    >
      {rows == null ? (
        <p className="pulse-empty">
          Fills in once Bento's daily menu log is running. It needs about two weeks of menus to be useful.
        </p>
      ) : rows.length === 0 ? (
        <p className="pulse-empty">No dish is served often and chosen rarely. Every regular dish finds takers.</p>
      ) : (
        <div className="pulse-ops-rare">
          {rows.map(r => (
            <div key={r.name} className="pulse-ops-rare-row">
              <span className="pulse-ops-dish">
                {r.name}
                <small>{r.halls.join(', ')}</small>
              </span>
              <span className="pulse-ops-rare-stat">
                picked on <strong>{Math.max(1, Math.round(r.pickRate * 100))}%</strong> of plates
              </span>
              <span className="pulse-ops-rare-stat">
                on the menu <strong>{r.services}</strong> times
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ── Production forecast ──────────────────────────────────────────────────────

export function ProductionForecast({ forecast, finance, days, period }) {
  const [hall, setHall] = useState('all');
  const halls = hallsIn(forecast);

  const { grid, max } = useMemo(() => {
    // Scale Bento's weekly pattern so the whole campus week sums to Dining's
    // meals per week. The pattern is Bento's; the volume is Dining's.
    const weekTotal = (forecast ?? []).reduce((s, c) => s + c.avgPlates, 0);
    const scale = weekTotal > 0 ? finance.mealsPerWeek / weekTotal : 0;
    const cells = (forecast ?? []).filter(c => hall === 'all' || c.hall === hall);

    const today = new Date();
    const g = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i + 1);
      const wd = date.getDay();
      const byMeal = Object.fromEntries(MEALS.map(([m]) => [
        m, cells.filter(c => c.weekday === wd && c.meal === m).reduce((s, c) => s + c.avgPlates * scale, 0),
      ]));
      return { date, wd, byMeal, total: Object.values(byMeal).reduce((a, b) => a + b, 0) };
    });
    const mx = Math.max(1, ...g.flatMap(r => Object.values(r.byMeal)));
    return { grid: g, max: mx };
  }, [forecast, finance.mealsPerWeek, hall]);

  const hasData = (forecast ?? []).length > 0;
  const round = n => (Math.round(n / 10) * 10).toLocaleString();

  return (
    <Card
      title="Expected plates, next 7 days"
      tip={`Bento's demand pattern by weekday, meal and hall ${period.in}, scaled so a full week equals ${finance.mealsPerWeek.toLocaleString()} campus meals. The pattern comes from Bento users. The volume comes from your meals-per-week figure, so swap in swipe counts for a sharper forecast.`}
    >
      {!hasData ? (
        <p className="pulse-empty">The forecast fills in once students have confirmed meals for a week.</p>
      ) : (
        <>
          <div className="pulse-ops-filters">
            <Pills label="Hall" value={hall} onChange={setHall}
              options={[['all', 'All halls'], ...halls.map(h => [h, h])]} />
          </div>
          <div className="pulse-ops-forecast" role="table" aria-label="Expected plates">
            <div className="pulse-ops-fr pulse-ops-th" role="row">
              <span role="columnheader">Day</span>
              {MEALS.map(([m, label]) => <span key={m} role="columnheader">{label}</span>)}
              <span role="columnheader">Total</span>
            </div>
            {grid.map(r => (
              <div key={r.date.toISOString()} className="pulse-ops-fr" role="row">
                <span role="cell" className="pulse-ops-day">
                  {WEEKDAY[r.wd]}
                  <small>{r.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</small>
                </span>
                {MEALS.map(([m]) => (
                  <span key={m} role="cell" className="pulse-ops-heat"
                    style={{ '--heat': (r.byMeal[m] / max).toFixed(2) }}>
                    {round(r.byMeal[m])}
                  </span>
                ))}
                <span role="cell" className="pulse-ops-num pulse-ops-total">{round(r.total)}</span>
              </div>
            ))}
          </div>
          {days < 14 && (
            <p className="pulse-sum-fine">
              Based on {days === 7 ? 'one week' : `${days} ${days === 1 ? 'day' : 'days'}`}. Pick 30 or 90 days for a steadier pattern.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

// ── Traffic by hour ──────────────────────────────────────────────────────────

const HOURS = Array.from({ length: 15 }, (_, i) => i + 7);   // 7am to 9pm
const hourLabel = h => (h === 12 ? '12p' : h > 12 ? `${h - 12}p` : `${h}a`);

export function TrafficByHour({ traffic, period }) {
  const halls = Object.keys(traffic ?? {}).filter(h => h !== 'Unattributed').sort();
  const max = Math.max(1, ...halls.flatMap(h => HOURS.map(x => traffic[h]?.[x] ?? 0)));

  return (
    <Card
      title="Busiest hours, by hall"
      tip={`Meals confirmed in each hour ${period.in}. Students confirm at the table or on the way out, so this tracks traffic closely, a little behind the door count. Use it to place staff and time production runs.`}
    >
      {halls.length === 0 ? (
        <p className="pulse-empty">No hall-tagged meals yet.</p>
      ) : (
        <div className="pulse-ops-traffic" role="table" aria-label="Busiest hours">
          <div className="pulse-ops-hr pulse-ops-th" role="row">
            <span role="columnheader" />
            {HOURS.map(h => <span key={h} role="columnheader">{hourLabel(h)}</span>)}
          </div>
          {halls.map(hall => {
            const peak = HOURS.reduce((best, h) => ((traffic[hall][h] ?? 0) > (traffic[hall][best] ?? 0) ? h : best), HOURS[0]);
            return (
              <div key={hall} className="pulse-ops-hr" role="row">
                <span role="rowheader" className="pulse-ops-hall">{hall}</span>
                {HOURS.map(h => {
                  const n = traffic[hall][h] ?? 0;
                  const heat = n / max;
                  return (
                    <span key={h} role="cell"
                      className={`pulse-ops-tcell${h === peak ? ' peak' : ''}${heat > 0.5 ? ' is-dark' : ''}`}
                      style={{ '--heat': heat.toFixed(2) }}
                      aria-label={`${hall}, ${hourLabel(h)}: ${n.toLocaleString()} meals${h === peak ? ', peak hour' : ''}`}
                      title={`${hall}, ${hourLabel(h)}: ${n.toLocaleString()} meals`}
                    >{n > 0 ? n.toLocaleString() : ''}</span>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      <div className="pulse-ops-legend">
        <span>Fewer meals</span>
        <i className="pulse-ops-legend-ramp" aria-hidden="true" />
        <span>More meals</span>
        <span className="pulse-ops-legend-peak"><i aria-hidden="true" />Peak hour</span>
      </div>
    </Card>
  );
}
