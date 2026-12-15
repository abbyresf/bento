/**
 * Dollar math for Bento Pulse.
 *
 * Bento never sees Dining's invoices, so every dollar figure here is an
 * estimate built from three inputs Dining controls:
 *   1. a food cost per serving for each of a handful of dish categories,
 *   2. how many meals the campus serves in a week (for the campus estimate),
 *   3. a weight per serving and a CO2 factor (for sustainability).
 * Every number the dashboard prints says which of these it rests on.
 *
 * Kept in this browser per university for now. A shared, Dining-owned copy
 * needs a table and is the next step once a school is live.
 */
import { useCallback, useState } from 'react';

export const SEMESTER_WEEKS = 15;

// Ordered for the settings form: the expensive line first.
export const CATEGORIES = [
  { id: 'protein',   label: 'Proteins and entrées',   cost: 2.25 },
  { id: 'starch',    label: 'Grains, pasta, potatoes', cost: 0.45 },
  { id: 'vegetable', label: 'Vegetables and sides',    cost: 0.70 },
  { id: 'salad',     label: 'Salads',                  cost: 0.85 },
  { id: 'breakfast', label: 'Dairy, fruit, breakfast', cost: 0.75 },
  { id: 'dessert',   label: 'Desserts and bakery',     cost: 0.65 },
  { id: 'other',     label: 'Everything else',         cost: 1.00 },
];

// First match wins, so the order settles dishes that hit two lists:
// "Caesar Salad" is a salad before it is anything with chicken in it, and
// "Pasta Primavera" is a starch rather than a vegetable.
const RULES = [
  ['salad',     /\bsalad|slaw\b/i],
  ['dessert',   /cake|cookie|brownie|\bpie\b|pudding|muffin|donut|doughnut|ice cream|cupcake|cobbler|crisp\b|tart\b|blondie|scone|pastry|danish/i],
  ['breakfast', /yogurt|parfait|fruit|oatmeal|granola|cereal|pancake|waffle|french toast|smoothie|cottage cheese/i],
  ['protein',   /chicken|beef|pork|turkey|lamb|fish|\bcod\b|salmon|tilapia|haddock|pollock|tuna|shrimp|tofu|tempeh|seitan|steak|meatball|sausage|bacon|\bham\b|burger|\begg|omelet|falafel|brisket|carnitas|wings?\b|tenders|schnitzel|kebab|gyro/i],
  ['starch',    /rice|pasta|quinoa|potato|fries|bread|noodle|couscous|pilaf|bagel|tortilla|\bmac\b|macaroni|penne|spaghetti|ziti|lasagna|orzo|polenta|farro|barley|roll\b|biscuit|grits|tots/i],
  ['vegetable', /brussels|broccoli|vegetable|medley|carrot|green bean|spinach|kale|squash|zucchini|cauliflower|\bcorn\b|peas\b|greens|asparagus|eggplant|beets?\b|cabbage|mushroom|peppers?\b|chickpea|lentil|beans?\b/i],
];

export function categorize(name) {
  for (const [id, re] of RULES) if (re.test(name ?? '')) return id;
  return 'other';
}

// Starting points until Dining supplies swipe counts. Labelled as estimates
// wherever they are used.
const DEFAULT_MEALS_PER_WEEK = { brandeis: 18000, tufts: 30000 };

export function defaultSettings(university) {
  return {
    costs: Object.fromEntries(CATEGORIES.map(c => [c.id, c.cost])),
    overrides: {},                   // dish name -> category id
    mealsPerWeek: DEFAULT_MEALS_PER_WEEK[university] ?? 15000,
    lbsPerServing: 0.3,              // about 5 oz, a standard dining portion
    co2PerLb: 2.5,                   // lb CO2e per lb of food wasted
  };
}

const keyFor = university => `pulse-finance:${university}`;

function readSettings(university) {
  const base = defaultSettings(university);
  try {
    const saved = JSON.parse(window.localStorage.getItem(keyFor(university)) ?? 'null');
    if (!saved) return base;
    return {
      ...base,
      ...saved,
      costs: { ...base.costs, ...(saved.costs ?? {}) },
      overrides: { ...(saved.overrides ?? {}) },
    };
  } catch {
    return base;
  }
}

export function useFinanceSettings(university) {
  const [state, setState] = useState(() => ({ university, settings: readSettings(university) }));
  // Re-read when the university changes, without an effect.
  const settings = state.university === university ? state.settings : readSettings(university);
  const save = useCallback(next => {
    setState({ university, settings: next });
    window.localStorage.setItem(keyFor(university), JSON.stringify(next));
  }, [university]);
  const reset = useCallback(() => {
    window.localStorage.removeItem(keyFor(university));
    setState({ university, settings: defaultSettings(university) });
  }, [university]);
  return [settings, save, reset];
}

export function categoryOf(name, settings) {
  return settings.overrides?.[name] ?? categorize(name);
}

export function costPerServing(name, settings) {
  const c = settings.costs[categoryOf(name, settings)];
  return Number.isFinite(c) && c >= 0 ? c : 0;
}

export function dishDollars(item, settings) {
  return (item?.wastedServings ?? 0) * costPerServing(item?.name, settings);
}

export function totalDollars(items, settings) {
  return (items ?? []).reduce((sum, i) => sum + dishDollars(i, settings), 0);
}

/**
 * How many campus meals each measured plate stands for over a window.
 * Measured plates are the ones where a Bento user said how much they ate;
 * the campus figure assumes everyone else wastes at the same rate. Never
 * below 1, so a tiny school never shows a campus figure under the measured one.
 */
export function campusFactor(waste, settings, days) {
  if (!waste?.platesMeasured) return null;
  const campusMeals = settings.mealsPerWeek * (days / 7);
  return Math.max(1, campusMeals / waste.platesMeasured);
}

export const toSemester = (amount, days) => (amount / days) * 7 * SEMESTER_WEEKS;

export function dollars(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1e6) return `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e4) return `$${Math.round(n / 1e3)}K`;
  return n >= 10 ? `$${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;
}

export function pounds(n) {
  if (!Number.isFinite(n) || n <= 0) return '—';
  return n >= 1e4 ? `${Math.round(n / 1e3)}K lb` : `${Math.round(n).toLocaleString()} lb`;
}

/**
 * The three dishes costing the most, each with the change most likely to cut
 * what is left on plates. The verdict reads off two signals Bento has for
 * every dish: how much of a portion students finish, and how they rate it.
 */
/** Fewest servings a dish needs to appear in Biggest costs as an early read. */
export const EARLY_MIN_SERVINGS = 3;

export function topActions(items, ratingsByName, settings, { limit = 3 } = {}) {
  const totalServings = (items ?? []).reduce((s, i) => s + i.servings, 0);
  // A dish needs real volume before it earns a line on an executive summary.
  // Early on (a new campus, a short range) no dish reaches that, and the card
  // sat empty. Then the next tier fills the gaps, flagged as an early read.
  const floor = Math.max(10, totalServings * 0.01);
  const priced = (items ?? [])
    .filter(i => i.wastedServings > 0)
    .map(i => ({ ...i, dollars: dishDollars(i, settings), rating: ratingsByName?.[i.name] ?? null }))
    .sort((a, b) => b.dollars - a.dollars);
  const solid = priced.filter(i => i.servings >= floor);
  const early = priced
    .filter(i => i.servings < floor && i.servings >= EARLY_MIN_SERVINGS)
    .map(i => ({ ...i, early: true }));

  return [...solid, ...early]
    .slice(0, limit)
    .map(i => {
      const leftPct = Math.round((1 - i.avgEaten) * 100);
      const cat = categoryOf(i.name, settings);
      // Under 2.75 is a clear verdict from students. A 2.9 is a plain dish,
      // and the portion is the likelier problem.
      const lowRated = i.rating != null && i.rating.avg < 2.75;
      let verdict, detail;
      if (lowRated && i.avgEaten < 0.6) {
        verdict = 'Rework or replace';
        detail = `Rated ${i.rating.avg.toFixed(1)} of 5, and students leave ${leftPct}% of every portion.`;
      } else if (lowRated) {
        verdict = 'Rework the recipe';
        detail = `Rated ${i.rating.avg.toFixed(1)} of 5. Students leave ${leftPct}% of each portion.`;
      } else if (i.avgEaten < 0.65) {
        verdict = cat === 'starch' || cat === 'vegetable' ? 'Smaller default scoop' : 'Smaller portions';
        detail = `Students take it, then leave ${leftPct}% of every portion.`;
      } else {
        verdict = 'Review portion size';
        detail = `Students leave ${leftPct}% of each portion, across ${i.servings.toLocaleString()} servings.`;
      }
      return { ...i, verdict, detail, category: cat };
    });
}

/** Dollars left per hall, from the per-hall dish breakdown. */
export function hallDollars(hallItems, settings) {
  return Object.entries(hallItems ?? {})
    .filter(([hall]) => hall !== 'Unattributed')
    .map(([hall, byName]) => ({
      hall,
      dollars: Object.entries(byName).reduce(
        (sum, [name, wasted]) => sum + wasted * costPerServing(name, settings), 0),
    }))
    .sort((a, b) => b.dollars - a.dollars);
}

/**
 * Collapse (dish, hall, meal) records into one row per dish for the chosen
 * hall and meal ('all' for either means no filter).
 */
export function aggregateDishes(records, { hall = 'all', meal = 'all' } = {}) {
  const byName = {};
  for (const r of records ?? []) {
    if (hall !== 'all' && r.hall !== hall) continue;
    if (meal !== 'all' && r.meal !== meal) continue;
    const e = byName[r.name] ??= { name: r.name, servings: 0, measured: 0, eaten: 0, wastedServings: 0 };
    e.servings += r.servings;
    e.measured += r.measured;
    e.eaten += r.eaten;
    e.wastedServings += r.wastedServings;
  }
  return Object.values(byName).map(e => ({
    ...e,
    eatenPct: e.measured > 0 ? e.eaten / e.measured : null,
  }));
}

/** Menu stats per dish for the chosen hall and meal: times served, share picked. */
export function aggregateMenu(records, { hall = 'all', meal = 'all' } = {}) {
  if (!records) return null;
  const byName = {};
  for (const r of records) {
    if (hall !== 'all' && r.hall !== hall) continue;
    if (meal !== 'all' && r.meal !== meal) continue;
    const e = byName[r.name] ??= { name: r.name, services: 0, plates: 0, picks: 0 };
    e.services += r.services;
    e.plates += r.plates;
    e.picks += r.picks;
  }
  for (const e of Object.values(byName)) e.pickRate = e.plates > 0 ? e.picks / e.plates : null;
  return byName;
}

// Served at least this often, to at least this many plates, and picked by
// fewer than this share: Dining is cooking it for almost nobody.
export const RARELY = { services: 6, plates: 50, rate: 0.05 };

export function isRarelyChosen(m) {
  return !!m && m.services >= RARELY.services && m.plates >= RARELY.plates
    && m.pickRate != null && m.pickRate < RARELY.rate;
}

// Below this many measured servings a verdict is noise.
const MIN_MEASURED = 10;

/**
 * Cut, fix or keep. Cut needs both signals against it: students rate it
 * poorly and leave most of it. Fix is one signal, which usually means the
 * portion or the recipe rather than the dish. Keep is everything students
 * finish and rate fairly.
 */
// reason states the figures, for the CSV and anywhere the numbers are not
// already on screen. advice is the plain next step for the dish table, where
// the figures sit in their own columns and repeating them buries the point.
export function dishVerdict(dish, rating, menu = null) {
  // Checked first: a dish almost nobody takes has too few plate reports for
  // the other signals, and its cost is in the kitchen, not on plates.
  if (isRarelyChosen(menu)) {
    return {
      id: 'cut', label: 'Cut',
      reason: `On the menu ${menu.services} times, picked on ${Math.round(menu.pickRate * 100)}% of plates. Likely cooked and thrown out.`,
      advice: 'Rarely taken. Likely cooked and thrown out.',
    };
  }
  if ((dish.measured ?? 0) < MIN_MEASURED || dish.eatenPct == null) {
    return { id: 'thin', label: 'Too few reports', reason: 'Not enough students have reported on this dish yet.', advice: 'Not enough reports yet.' };
  }
  const leftPct = Math.round((1 - dish.eatenPct) * 100);
  const r = rating?.avg;
  if (r != null && r < 2.75 && dish.eatenPct < 0.6) {
    return { id: 'cut', label: 'Cut', reason: `Rated ${r.toFixed(1)} and ${leftPct}% left. Students neither like nor finish it.`, advice: 'Students neither like it nor finish it.' };
  }
  if (dish.eatenPct < 0.7) {
    return { id: 'fix', label: 'Fix', reason: `${leftPct}% of each portion left${r != null ? `, rated ${r.toFixed(1)}` : ''}. Try a smaller portion or a recipe change.`, advice: 'Too much is left. Try a smaller portion or a recipe change.' };
  }
  if (r != null && r < 3) {
    return { id: 'fix', label: 'Fix', reason: `Finished, but rated ${r.toFixed(1)}. The recipe is the likelier problem.`, advice: 'Finished but rated low. Look at the recipe.' };
  }
  return { id: 'keep', label: 'Keep', reason: `Students finish ${100 - leftPct}%${r != null ? ` and rate it ${r.toFixed(1)}` : ''}.`, advice: r != null ? 'Students like it and finish it.' : 'Students finish it.' };
}

export function pctChange(now, before) {
  if (!Number.isFinite(now) || !Number.isFinite(before) || before <= 0) return null;
  return Math.round(((now - before) / before) * 100);
}
