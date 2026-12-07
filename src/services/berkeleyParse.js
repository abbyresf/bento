/* The UC Berkeley menu parser. Server side only: api/berkeley.js runs it.
 *
 * Cal Dining publishes one Eatec export per hall per day, a ~200 KB XML file at
 * dining.berkeley.edu/wp-content/uploads/menus-exportimport/<Hall>_<YYYYMMDD>.xml:
 *
 *   <menu location="Cafe 3" mealperiodname="Fall - Breakfast" mealstarttime="07:00" mealendtime="10:00">
 *     <nutrients>Calories (kcal)|Total Lipid/Fat (g)|...|</nutrients>
 *     <recipes>
 *       <recipe category="Center Plate" shortName="Scrambled Eggs" servingSize="3.93" servingSizeUnit="oz"
 *               nutrients="184.98|12.88|...|">
 *         <allergens><allergen id="Egg">Yes</allergen>...</allergens>
 *         <dietaryChoices><dietaryChoice id="Vegan Option">No</dietaryChoice>...</dietaryChoices>
 *         <ingredients><![CDATA[ ... ]]></ingredients>
 *
 * Every dish answers all twelve allergens Yes or No, so unlike BU and Emerson,
 * Berkeley says when a dish is free of one. A "Gluten: No" and "Wheat: No" dish is
 * tagged gluten-free on that basis. The ingredient check (buIngredients.js) still
 * runs on every dish and only ever makes it stricter.
 *
 * The file is regular enough to read with patterns, so no XML library is needed.
 * `parseBerkeleyMenu` returns the same { meals, isOpen, hours } as the BU parser. */
import { parseServingSize } from '../utils/servingSize.js';
import { reconcileDish } from './buIngredients.js';

const ALLERGENS = {
  milk: 'milk', egg: 'eggs', fish: 'fish', shellfish: 'shellfish', 'tree nuts': 'tree nuts',
  wheat: 'wheat', peanuts: 'peanuts', soybeans: 'soy', sesame: 'sesame',
};

// Categories that hold spreads and condiments, not food a plate is built from.
const SKIP_CATEGORIES = /^(?:bread spreads|appetizers\/condiments|condiments?)$/i;

// The same cap as the Bon Appétit parser. Berkeley had nothing near it on 8 Dec 2026.
const MAX_CALORIES = 1200;

/* Eatec writes ingredient names noun first: "Milk Coconut Unsweetened", "Meat Alternative Sausage", "Patty JUST
   Egg VEGAN". The ingredient check reads plant lookalikes in the usual order, so the few that matter are turned
   around before it runs. Without this, coconut milk read as dairy and a Beyond sausage as meat. */
const PLANT_FIRST = /\b(?:milk|creamer|cream|yogurt|cheese)\s+(coconut|oat|almond|soy|soya|rice|cashew|pea|plant[- ]based|vegan|non[- ]?dairy)\b/gi;
export function eatecPlainOrder(text) {
  return String(text ?? '')
    .replace(PLANT_FIRST, (m, plant) => `${plant} ${m.split(/\s+/)[0]}`)
    .replace(/\bmeat\s+alternative\b/gi, 'plant-based meat')
    .replace(/\bjust\s+egg\b/gi, 'plant-based egg');
}

const decode = (s) => String(s ?? '')
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_][\w-]*)="([^"]*)"/g)) out[m[1]] = decode(m[2]);
  return out;
}

/* Yes/No answers in a block: <allergen id="Milk">Yes</allergen> as { milk: true }. */
function answers(block, tag) {
  const out = {};
  for (const m of block.matchAll(new RegExp(`<${tag}\\s+id="([^"]*)"\\s*>\\s*([^<]*?)\\s*</${tag}>`, 'g'))) {
    out[decode(m[1]).trim().toLowerCase()] = /^yes$/i.test(m[2]);
  }
  return out;
}

/* The meal a period belongs to, or null. "Fall - Brunch" is breakfast when it starts before 11am, lunch from 11am. */
export function berkeleyMealPeriod(name = '', starttime = '') {
  const s = String(name).toLowerCase();
  if (s.includes('breakfast')) return 'breakfast';
  if (s.includes('brunch')) {
    const hour = parseInt(String(starttime).split(':')[0], 10);
    return Number.isFinite(hour) && hour < 11 ? 'breakfast' : 'lunch';
  }
  if (s.includes('lunch')) return 'lunch';
  if (s.includes('dinner')) return 'dinner';
  return null;
}

/* The coarse station kind the plate planner groups by. Foothill names its stations: Iron & Ember is the grill,
   Fire & Flour the pizza oven, Pure Plates the allergen-friendly line. */
export function berkeleyStationKind(category = '') {
  const s = category.toLowerCase();
  if (s.includes('allergen') || s.includes('pure plates')) return 'allgood';
  if (s.includes('grill') || s.includes('griddle') || s.includes('ember')) return 'grill';
  if (s.includes('pizza') || s.includes('fire & flour')) return 'pizza';
  if (s.includes('deli')) return 'deli';
  if (s.includes('salad') || s.includes('fruit')) return 'salad';
  if (s.includes('soup')) return 'soup';
  if (s.includes('cereal') || s.includes('grain') || s.includes('breakfast') || s.includes('yogurt')) return 'breakfast';
  if (s.includes('dessert') || s.includes('soft serve') || s.includes('pastr') || s.includes('bagel') || s.includes('bread')) return 'bakery';
  return 'entree';
}

/* "07:00" to "10:00" as { start: 7, end: 10 }, or null. */
export function berkeleyHours(starttime, endtime) {
  const toHours = (t) => {
    const m = String(t ?? '').match(/^(\d{1,2}):(\d{2})/);
    return m ? parseInt(m[1], 10) + parseInt(m[2], 10) / 60 : null;
  };
  const start = toHours(starttime);
  const end = toHours(endtime);
  return start !== null && end !== null && end > start ? { start, end } : null;
}

const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

function allIngredients(text) {
  const names = text
    .replace(/[()[\]]/g, ',')
    .split(/[,;]/)
    .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter((s) => s.length > 1 && s.length < 60);
  return [...new Set(names)].slice(0, 120);
}

/* One recipe as a dish, or null when it cannot go on a plate. `header` is the menu's nutrient names, lower case. */
export function buildBerkeleyItem(recipeXml, { header, mealPeriod }) {
  const open = recipeXml.match(/^<recipe\b[^>]*>/)?.[0] ?? '';
  const a = attrs(open);
  const name = (a.shortName || a.description || '').replace(/\s+/g, ' ').trim();
  if (!name) return null;

  const values = String(a.nutrients ?? '').split('|');
  const value = (prefix) => {
    const i = header.findIndex((h) => h.startsWith(prefix));
    const raw = i === -1 ? '' : String(values[i] ?? '').trim();
    const n = raw === '' ? NaN : Number(raw);
    return Number.isFinite(n) ? Math.round(n) : null;
  };
  const calories = value('calories');
  if (calories === null || calories > MAX_CALORIES) return null;

  const allergenAnswers = answers(recipeXml, 'allergen');
  const dietAnswers = answers(recipeXml, 'dietaryChoice');

  const labeled = Object.entries(ALLERGENS).filter(([k]) => allergenAnswers[k]).map(([, v]) => v);
  const tags = [];
  if (dietAnswers['vegan option']) tags.push('vegan', 'vegetarian');
  else if (dietAnswers['vegetarian option']) tags.push('vegetarian');
  if (dietAnswers.halal && !allergenAnswers.pork && !allergenAnswers.alcohol) tags.push('halal');
  if (dietAnswers.kosher) tags.push('kosher');
  // Gluten-free only on an explicit No to both, never on a missing answer.
  if (allergenAnswers.gluten === false && allergenAnswers.wheat === false) tags.push('glutenFree');
  if (allergenAnswers.pork) for (const t of ['vegan', 'vegetarian']) if (tags.includes(t)) tags.splice(tags.indexOf(t), 1);

  const ingredientText = decode(recipeXml.match(/<ingredients>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/ingredients>/)?.[1] ?? '').trim();
  const { allergens: checkedAllergens, tags: checkedTags, check } = reconcileDish({ allergens: labeled, tags }, eatecPlainOrder(ingredientText || name));
  // A dish whose allergen block is missing says nothing, so it gets every allergen, as in the Bon Appétit parser.
  const unverified = Object.keys(allergenAnswers).length === 0;
  const allergens = unverified ? Object.values(ALLERGENS) : checkedAllergens;

  const category = (a.category || '').replace(/\s+/g, ' ').trim();
  return {
    id: `ucb_${slugOf(name)}`,
    name,
    station: berkeleyStationKind(category),
    stationName: category || null,
    stations: category ? [category] : [],
    meal: mealPeriod,
    nutrition: {
      calories,
      protein: value('protein') ?? 0,
      carbs: value('carbohydrate') ?? 0,
      fat: value('total lipid') ?? 0,
      sodium: value('sodium') ?? 0,
      fiber: value('total dietary fiber') ?? 0,
      sugar: value('sugar') ?? 0,
    },
    serving: parseServingSize(a.servingSize ? `${Number(a.servingSize)} ${a.servingSizeUnit ?? ''}`.trim() : ''),
    tags: checkedTags,
    ingredients: allIngredients(ingredientText),
    allergens,
    ...(Object.keys(check).length ? { ingredientCheck: check } : {}),
    ...(ingredientText ? {} : { noIngredients: true }),
    ...(unverified ? { allergensUnverified: true } : {}),
  };
}

/* One hall's file for one day as { meals, isOpen, hours }. */
export function parseBerkeleyMenu(xml) {
  const meals = { breakfast: [], lunch: [], dinner: [] };
  const hours = {};
  for (const m of String(xml ?? '').matchAll(/<menu\b[^>]*>[\s\S]*?<\/menu>/g)) {
    const block = m[0];
    const menu = attrs(block.match(/^<menu\b[^>]*>/)[0]);
    const mealPeriod = berkeleyMealPeriod(menu.mealperiodname, menu.mealstarttime);
    if (!mealPeriod) continue;

    const span = berkeleyHours(menu.mealstarttime, menu.mealendtime);
    if (span) hours[mealPeriod] = hours[mealPeriod] ? { start: Math.min(hours[mealPeriod].start, span.start), end: Math.max(hours[mealPeriod].end, span.end) } : span;

    const header = (block.match(/<nutrients>([^<]*)<\/nutrients>/)?.[1] ?? '').split('|').map((h) => h.trim().toLowerCase());
    const seen = new Set(meals[mealPeriod].map((d) => `${d.stationName}|${d.id}`));
    for (const r of block.matchAll(/<recipe\b[^>]*>[\s\S]*?<\/recipe>/g)) {
      const category = attrs(r[0].match(/^<recipe\b[^>]*>/)[0]).category ?? '';
      if (SKIP_CATEGORIES.test(category.trim())) continue;
      const item = buildBerkeleyItem(r[0], { header, mealPeriod });
      if (!item) continue;
      const key = `${item.stationName}|${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      item.position = meals[mealPeriod].length;
      meals[mealPeriod].push(item);
    }
  }
  return { meals, isOpen: Object.values(meals).some((a) => a.length > 0), hours };
}
