/* The Bon Appétit menu parser. Server side only: api/bonappetit.js runs it.
 *
 * Bon Appétit runs dining at MIT, Emerson and Stonehill, among others, each on a
 * <school>.cafebonappetit.com site. A hall's page for one date,
 * /cafe/<hall>/<YYYY-MM-DD>/, carries the whole menu as JavaScript objects:
 *
 *   Bamco.menu_items = { "<id>": { label, ingredients, cor_icon, nutrition_details, ... }, ... };
 *   Bamco.dayparts['1'] = { label: "Breakfast", starttime: "08:00", endtime: "11:00",
 *                           stations: [{ label: "omelet", items: ["<id>", ...] }, ...] };
 *
 * So nothing is scraped out of HTML. The objects are cut out of the page and read
 * as JSON. `parseBonAppetitPage` returns the same { meals, isOpen, hours } the
 * BU parser does, so the client reads it the same way.
 *
 * Diet and allergen labels come from `cor_icon`. Every dish's ingredient text
 * (its name, when it has none) is also run through the BU ingredient check
 * (buIngredients.js), which only ever makes a dish stricter. Bon Appétit labels
 * do slip: on 8 Dec 2026 MIT listed "shredded chicken with cilantro and lime"
 * as vegan, with no ingredients. */
import { parseServingSize } from '../utils/servingSize.js';
import { reconcileDish } from './buIngredients.js';

// cor_icon labels, as Bon Appétit names them, in the app's vocabulary.
const DIET_TAGS = {
  vegan: ['vegan', 'vegetarian'],
  vegetarian: ['vegetarian'],
  halal: ['halal'],
  kosher: ['kosher'],
  // Emerson's label. MIT and Stonehill use the Wheat/Gluten allergen instead.
  'made without gluten-containing ingredients': ['glutenFree'],
};
const ALLERGENS = {
  milk: 'milk', egg: 'eggs', soy: 'soy', 'wheat/gluten': 'wheat', wheat: 'wheat', fish: 'fish',
  shellfish: 'shellfish', 'tree nut': 'tree nuts', peanut: 'peanuts', sesame: 'sesame',
};

// Stations that hold sauces and sprinkles, not food a plate is built from.
const SKIP_STATIONS = /^(?:condiments?|toppings?|ice cream toppings?|dressings?)$/i;

// A dish over this, once split into portions, is a bulk amount, not a serving: MIT listed a tray of jelly
// donuts at 8,550 and a 12 oz box of saltines at 1,360, Stonehill a 21 oz tray of chicken thighs at 1,320.
const MAX_CALORIES = 1200;

// Units a whole item is cut into. Emerson lists a pizza whole, with { portion: "8.00", uom: "slice" }.
// A drink's portion is in ounces and is not a count, so it is left alone.
const COUNT_UNITS = /^(?:slices?|pieces?|each|servings?|portions?|wedges?)$/i;

// Every allergen the app filters on. A dish with no ingredient list and no allergen label gets all of them,
// so it is never offered to a student with an allergy. Emerson published 95 of 263 dishes that way on
// 8 Dec 2026, a cheese pizza among them. Allergens are never shown to students, only filtered on.
const EVERY_ALLERGEN = ['milk', 'eggs', 'wheat', 'soy', 'fish', 'shellfish', 'tree nuts', 'peanuts', 'sesame'];

/* The meal a daypart belongs to, or null for late night and anything else.
   Brunch is breakfast when it starts before 11am, lunch from 11am, the rule the BU parser uses. */
export function bonAppetitMealPeriod(label = '', starttime = '') {
  const s = String(label).trim().toLowerCase();
  if (s === 'breakfast' || s === 'lunch' || s === 'dinner') return s;
  if (s === 'brunch') {
    const hour = parseInt(String(starttime).split(':')[0], 10);
    return Number.isFinite(hour) && hour < 11 ? 'breakfast' : 'lunch';
  }
  return null;
}

/* The coarse station kind the plate planner groups by. */
export function bonAppetitStationKind(name = '') {
  const s = name.toLowerCase();
  // Bon Appétit's branded station names are mapped first: Grate & Griddle is the grill, Wood & Stone the pizza
  // oven, Stocks & Kettles the soups, Leaves & Greens the salad bar, Bread & Pickles the deli.
  if (s.includes('oasis') || s.includes('gluten') || s.includes('allergen')) return 'allgood';
  if (s.includes('breakfast') || s.includes('omelet') || s.includes('cereal')) return 'breakfast';
  if (s.includes('soup') || s.includes('stockpot') || s.includes('kettle')) return 'soup';
  if (s.includes('salad') || s.includes('fruit') || s.includes('greens')) return 'salad';
  if (s.includes('grill') || s.includes('griddle')) return 'grill';
  if (s.includes('deli') || s.includes('sandwich') || s.includes('pickles')) return 'deli';
  if (s.includes('pizza') || s.includes('wood & stone')) return 'pizza';
  if (s.includes('dessert') || s.includes('bakery') || s.includes('ice cream') || s.includes('pastry') || s.includes('butter & sugar') || s.includes('bread')) return 'bakery';
  if (s.includes('beverage') || s.includes('drink') || s.includes('coffee') || s.includes('blend')) return 'beverage';
  return 'entree';
}

/* "08:00" to "11:00" as { start: 8, end: 11 }, or null for a span past midnight. */
export function bonAppetitHours(starttime, endtime) {
  const toHours = (t) => {
    const m = String(t ?? '').match(/^(\d{1,2}):(\d{2})/);
    return m ? parseInt(m[1], 10) + parseInt(m[2], 10) / 60 : null;
  };
  const start = toHours(starttime);
  const end = toHours(endtime);
  return start !== null && end !== null && end > start ? { start, end } : null;
}

/* The JSON value that starts at the first { after `from`, read by matching braces outside strings. */
function readObject(html, from) {
  const start = html.indexOf('{', from);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1));
  }
  return null;
}

/* Every Bamco object the parser needs, or null when the page has no menu (a closed hall). */
export function readBamco(html) {
  const at = html.indexOf('Bamco.menu_items =');
  const items = at === -1 ? null : readObject(html, at);
  const dayparts = [];
  for (const m of html.matchAll(/Bamco\.dayparts\['(\d+)'\]\s*=\s*/g)) {
    const d = readObject(html, m.index + m[0].length - 1);
    if (d) dayparts.push(d);
  }
  return items ? { items, dayparts } : null;
}

const num = (v) => {
  const s = String(v ?? '').trim();
  if (/^<\s*1/.test(s)) return 0;
  const m = s.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Math.round(Number(m[0])) : null;
};

const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// Bon Appétit writes names in lower case. "grilled chicken breast" becomes "Grilled Chicken Breast".
const SMALL = new Set(['a', 'an', 'and', 'or', 'of', 'with', 'in', 'on', 'the', 'to', 'for', 'de', 'la']);
export function titleCase(s) {
  return s.replace(/\s+/g, ' ').trim().split(' ').map((w, i) =>
    i > 0 && SMALL.has(w) ? w : w.replace(/(^|[-(/])([a-z])/g, (_, p, c) => p + c.toUpperCase())).join(' ');
}

const stationTitle = (label) => titleCase(String(label ?? '').replace(/^@/, ''));

/* Every ingredient named in the text, nested ones included, as the BU parser lists them. */
function allIngredients(text) {
  const names = text
    .replace(/[()[\]]/g, ',')
    .split(/[,;]/)
    .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter((s) => s.length > 1 && s.length < 60);
  return [...new Set(names)].slice(0, 120);
}

/* One dish, or null when it cannot go on a plate: no name, no calories, or a batch total. */
export function buildBonAppetitItem(raw, { prefix, stationLabel, mealPeriod }) {
  const name = titleCase(String(raw?.label ?? '').replace(/\u00a0/g, ' '));
  if (!name) return null;
  const facts = raw.nutrition_details && typeof raw.nutrition_details === 'object' ? raw.nutrition_details : {};
  // A whole item listed with its portion count (a pizza in 8 slices) is read as one portion.
  const cut = Array.isArray(raw.sizes) ? raw.sizes[0] : null;
  const portions = Number(cut?.portion);
  const per = portions > 1 && COUNT_UNITS.test(String(cut?.uom ?? '').trim()) ? portions : 1;
  const value = (key) => {
    const v = num(facts[key]?.value);
    return v === null ? null : Math.round(v / per);
  };
  const calories = value('calories');
  if (calories === null || calories > MAX_CALORIES) return null;

  const icons = raw.cor_icon && typeof raw.cor_icon === 'object' ? Object.values(raw.cor_icon) : [];
  const tags = [];
  const labeled = [];
  for (const icon of icons) {
    const key = String(icon).trim().toLowerCase();
    for (const t of DIET_TAGS[key] ?? []) if (!tags.includes(t)) tags.push(t);
    const a = ALLERGENS[key];
    if (a && !labeled.includes(a)) labeled.push(a);
  }

  const ingredientText = String(raw.ingredients ?? '').trim();
  // With no ingredient list, the name is checked instead: a dish named for chicken is not vegan, whatever its
  // label says. Names are not checked when ingredients exist, since "(No Sesame)" or "plant-based chorizo"
  // in a name would read as the real thing.
  const { allergens: checkedAllergens, tags: checkedTags, check } = reconcileDish({ allergens: labeled, tags }, ingredientText || name);
  const unverified = !ingredientText && labeled.length === 0;
  const allergens = unverified ? [...EVERY_ALLERGEN] : checkedAllergens;

  const size = facts.servingSize;
  const stationName = stationTitle(stationLabel);
  return {
    id: `${prefix}${slugOf(name)}`,
    name,
    station: bonAppetitStationKind(stationName),
    stationName,
    stations: [stationName],
    meal: mealPeriod,
    nutrition: {
      calories,
      protein: value('proteinContent') ?? 0,
      carbs: value('carbohydrateContent') ?? 0,
      fat: value('fatContent') ?? 0,
      sodium: value('sodiumContent') ?? 0,
      fiber: value('fiberContent') ?? 0,
      sugar: value('sugarContent') ?? 0,
    },
    serving: per > 1
      ? parseServingSize(`1 ${String(cut.uom).replace(/s$/i, '')}`)
      : parseServingSize(size?.value ? `${size.value} ${size.unit ?? ''}`.trim() : ''),
    tags: checkedTags,
    ingredients: allIngredients(ingredientText),
    allergens,
    ...(Object.keys(check).length ? { ingredientCheck: check } : {}),
    ...(ingredientText ? {} : { noIngredients: true }),
    ...(unverified ? { allergensUnverified: true } : {}),
    ...(icons.some((i) => /information unavailable/i.test(i)) ? { labelsIncomplete: true } : {}),
  };
}

/* A hall's page for one date as { meals, isOpen, hours }. `prefix` namespaces item ids, 'mit_' for MIT. */
export function parseBonAppetitPage(html, { prefix }) {
  const meals = { breakfast: [], lunch: [], dinner: [] };
  const hours = {};
  const bamco = readBamco(html);
  if (!bamco) return { meals, isOpen: false, hours };

  for (const daypart of bamco.dayparts) {
    const mealPeriod = bonAppetitMealPeriod(daypart.label, daypart.starttime);
    if (!mealPeriod) continue;

    // When two dayparts map to one meal (brunch and lunch), the meal runs from the first start to the last end.
    const span = bonAppetitHours(daypart.starttime, daypart.endtime);
    if (span) hours[mealPeriod] = hours[mealPeriod] ? { start: Math.min(hours[mealPeriod].start, span.start), end: Math.max(hours[mealPeriod].end, span.end) } : span;

    // A station often lists the same dish twice, today's and an "offered often" copy. One is kept.
    const seen = new Set(meals[mealPeriod].map((d) => `${d.stationName}|${d.id}`));
    for (const station of daypart.stations ?? []) {
      if (SKIP_STATIONS.test(String(station.label ?? '').trim())) continue;
      for (const id of station.items ?? []) {
        const item = buildBonAppetitItem(bamco.items[id], { prefix, stationLabel: station.label, mealPeriod });
        if (!item) continue;
        const key = `${item.stationName}|${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        item.position = meals[mealPeriod].length;
        meals[mealPeriod].push(item);
      }
    }
  }
  return { meals, isOpen: Object.values(meals).some((a) => a.length > 0), hours };
}
