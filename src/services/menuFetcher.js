// Generic dining menu fetcher.
//
// fetchDiningMenu(config) accepts a university config object and returns menus
// in the standard shape. See BRANDEIS_CONFIG below for the expected shape.
//
// CORS: In development, Vite proxies /api/dining/* → brandeishospitality.com.
//       In production, a Vercel serverless function handles the same path.

// ── Brandeis helpers ──────────────────────────────────────────────────────────

import { servingSizeFromParts } from '../utils/servingSize.js';
import { parseBrandeisDoc } from './brandeisParse.js';
import { API_BASE } from '../lib/apiBase.js';

/* /api/dining returns parsed JSON now, so the browser does no HTML work at all.
 *
 * It used to hand back the upstream page, which meant 17.9 MB across the three
 * halls and a main-thread DOMParser run on every app open. That is what made an
 * iOS PWA stall on "Fetching today's menu".
 *
 * The HTML branch stays for one reason: a service worker or an edge node may
 * still be holding a cached page from before this shipped, and a student on
 * that copy should get a menu rather than a crash. It parses with the same
 * shared module, so both paths produce identical output, and it can be deleted
 * once the old caches have aged out. */
function brandeisParseLocationPage(text) {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    const data = JSON.parse(trimmed);
    return { meals: data.meals, isOpen: data.isOpen };
  }
  return parseBrandeisDoc(new DOMParser().parseFromString(text, 'text/html'));
}

// ── Brandeis config ───────────────────────────────────────────────────────────

export const BRANDEIS_CONFIG = {
  locations: {
    // Sherman is one hall with two serving tables. Both are fetched separately
    // because Brandeis publishes them as separate pages, then merged into a
    // single location so a plate can draw from either. `sourceLabel` is what
    // the UI shows per item so you know which table to walk to.
    sherman: {
      id: 'sherman',
      slug: 'the-farm-table-at-sherman-2',
      name: 'Sherman Dining Hall',
      shortName: 'Sherman',
      sourceLabel: 'Farm Table',
    },
    usdan: {
      id: 'usdan',
      slug: 'lower-usdan',
      name: 'Usdan Kitchen',
      shortName: 'Usdan',
    },
    kosher: {
      id: 'kosher',
      slug: 'the-farm-table-at-sherman',
      name: 'Kosher Table at Sherman',
      shortName: 'Kosher',
      sourceLabel: 'Kosher Table',
      allItemsKosher: true,
      mergeInto: 'sherman',
    },
  },
  getDiningUrl(slug, dateStr) {
    return `${API_BASE}/api/dining/locations/${slug}/?date=${dateStr}`;
  },
  parseLocationPage: brandeisParseLocationPage,
};

// Collapses repeats of the same dish within one meal period.
//
// Brandeis lists a dish under every station that serves it, which is true to
// the hall — sliced red onions really are at the grill, the salad bar and the
// deli — but it means one dish arrives three times with the same recipe id.
// Left alone, the browse list shows it three times and, worse, selecting it
// once yields three servings, because selection is by id and every copy
// matches. The first occurrence wins; station is only used for grouping.
//
// The stations of the copies are kept on the one that stays (`stations`), so the
// plate planner still knows red onions can top a burger, a salad or a sandwich.
export function dedupeMeals(meals) {
  for (const period of Object.keys(meals)) {
    const kept = new Map();
    meals[period] = meals[period].filter(item => {
      const first = kept.get(item.id);
      if (first) {
        for (const st of item.stations ?? []) {
          if (!first.stations.includes(st)) first.stations = [...first.stations, st];
        }
        return false;
      }
      kept.set(item.id, item);
      return true;
    });
  }
  return meals;
}

// ── Generic fetcher ───────────────────────────────────────────────────────────

// Fetch the full menu for all locations defined in config.
// dateStr — optional YYYY-MM-DD; defaults to today.
// Throws if all fetches return empty menus — callers handle the fallback.
export async function fetchDiningMenu(config, dateStr = null) {
  // Tufts is paused (see data/universities.js). Stop here, so no screen or timer can reach its feed.
  if (config === TUFTS_CONFIG) throw new Error('Tufts menus are paused');
  if (DEMO_CONFIG && config === DEMO_CONFIG) {
    const { mockCampusMenu } = await import('../lib/mockCampusMenu.js');
    return mockCampusMenu(config);
  }
  if (!dateStr) {
    const now = new Date();
    dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  const locationResults = await Promise.all(
    Object.entries(config.locations).map(async ([locationId, locationConfig]) => {
      // Two attempts, not one.
      //
      // A location whose fetch fails comes back with an empty menu, and the UI
      // reads an empty menu as "Closed today", padlock and all. So a single
      // transient timeout took a dining hall off the menu for the rest of the
      // day, and the student had no way to tell that apart from a hall that was
      // genuinely shut. Usdan is the largest page of the three and timed out
      // most often, which is why it was the one that kept disappearing.
      //
      // The retry is immediate rather than backed off: the common failure is a
      // cold cache on the first request, which the first attempt has just
      // warmed, so the second usually lands quickly.
      let lastError = null;
      for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const url = config.getDiningUrl(locationConfig.slug, dateStr);
        // 25s, not 10s. Each location page is 700-950 KB gzipped and the three
        // are fetched in parallel, so a day view pulls roughly 2.5 MB and needs
        // about 2 Mbps sustained to finish inside 10 seconds. Campus wifi at
        // lunchtime does not reliably provide that. When all three time out
        // together the whole fetch is treated as a hard failure, which is the
        // "Couldn't reach dining servers" students were seeing against dining
        // servers that were in fact responding in under half a second.
        const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${locationConfig.slug}`);
        const html = await res.text();
        const { meals: parsedMeals, isOpen, hours } = config.parseLocationPage(html);
        const meals = dedupeMeals(parsedMeals);
        // Force-tag every item from an allItemsKosher location so the optimizer
        // can safely include them for kosher dietary restrictions.
        if (locationConfig.allItemsKosher) {
          Object.values(meals).forEach(items =>
            items.forEach(item => { if (!item.tags.includes('kosher')) item.tags.push('kosher'); })
          );
        }
        // Stamp the serving table on each item before locations are merged —
        // afterwards there is no way to tell which table an item came from.
        if (locationConfig.sourceLabel) {
          Object.values(meals).forEach(items =>
            items.forEach(item => { item.source = locationConfig.sourceLabel; })
          );
        }
        return [locationId, { ...locationConfig, meals, isOpen, ...(hours && Object.keys(hours).length ? { hours } : {}) }];
      } catch (err) {
        lastError = err;
      }
      }

      // Both attempts failed. `fetchFailed` is what lets the UI say "menu did
      // not load, retry" instead of lying about the hall being closed.
      console.warn(`Failed to fetch ${locationConfig.name}:`, lastError?.message);
      return [locationId, {
        ...locationConfig,
        meals: { breakfast: [], lunch: [], dinner: [] },
        isOpen: true,
        fetchFailed: true,
      }];
    })
  );

  const locations = Object.fromEntries(locationResults);

  // Fold each location that declares `mergeInto` into its target, so tables
  // sharing a dining hall become one selectable location and a single plate can
  // draw from both. Items keep their `source`, so the UI can still say which
  // table to walk to. Kosher items stay tagged 'kosher', so a student who has
  // set the kosher restriction is filtered to them by the optimizer.
  for (const [locationId, locationConfig] of Object.entries(config.locations)) {
    const target = locationConfig.mergeInto;
    if (!target || !locations[locationId] || !locations[target]) continue;
    for (const period of ['breakfast', 'lunch', 'dinner']) {
      locations[target].meals[period] = [
        ...(locations[target].meals[period] ?? []),
        ...(locations[locationId].meals[period] ?? []),
      ];
    }
    locations[target].isOpen = locations[target].isOpen || locations[locationId].isOpen;
    // The merged hall counts as failed only when nothing arrived from either
    // table. Sherman with a working Farm Table and a broken Kosher Table is a
    // hall with a menu, not a hall that failed to load.
    locations[target].fetchFailed =
      (locations[target].fetchFailed ?? false) && (locations[locationId].fetchFailed ?? false);
    dedupeMeals(locations[target].meals);
    delete locations[locationId];
  }

  const result = {
    date: dateStr,
    locations,
  };

  // Only a hard failure when EVERY location failed to fetch. This used to be
  // inferred from "isOpen true and no items", which also matched a hall that
  // answered normally and had nothing published, so `fetchFailed` now says it
  // outright instead of being guessed at.
  const allFailed = Object.values(result.locations).every(
    loc => loc.fetchFailed === true
  );

  if (allFailed) {
    throw new Error('All location fetches returned empty menus');
  }

  return result;
}

export const fetchBrandeisMenu = (dateStr = null) => fetchDiningMenu(BRANDEIS_CONFIG, dateStr);

// ── Tufts helpers ─────────────────────────────────────────────────────────────

// Maps a Nutrislice icon slug/help_text to a Bento allergen key.
// Returns null if the slug is not a recognized allergen.
function tuftsMapAllergen(slug) {
  switch (slug) {
    case 'milk':       return 'milk';
    case 'egg':        return 'eggs';
    case 'soy':        return 'soy';
    case 'gluten':
    case 'wheat':      return 'wheat';
    case 'fish':       return 'fish';
    case 'shellfish':  return 'shellfish';
    case 'tree-nuts':
    case 'tree_nuts':
    case 'treenuts':   return 'tree nuts';   // the spelling passesHardRestrictions matches
    case 'peanuts':
    case 'peanut':     return 'peanuts';
    case 'sesame':     return 'sesame';
    default:           return null;
  }
}

// Maps a Nutrislice icon slug to a Bento dietary tag.
// Returns null if it's not a recognized dietary tag.
function tuftsMapTag(slug, helpText) {
  const h = helpText.toLowerCase();
  if (slug === 'vegan'         || h.includes('vegan'))        return ['vegan', 'vegetarian'];
  if (slug === 'vegetarian'    || h.includes('vegetarian'))   return ['vegetarian'];
  if (slug === 'halal'         || h.includes('halal'))        return ['halal'];
  if (slug === 'kosher'        || h.includes('kosher'))       return ['kosher'];
  if (slug === 'gluten-free'   || h.includes('gluten-free') || h.includes('gluten free')) return ['glutenFree'];
  if (slug === 'dairy-free'    || h.includes('dairy-free')  || h.includes('dairy free'))  return ['dairyFree'];
  if (slug === 'nut-free'      || h.includes('nut-free')    || h.includes('nut free'))    return ['nutFree'];
  return null;
}

function tuftsParseStation(foodCategory) {
  const s = (foodCategory ?? '').toLowerCase();
  if (s.includes('grill'))                                            return 'grill';
  if (s.includes('deli') || s.includes('sandwich'))                  return 'deli';
  if (s.includes('salad') || s.includes('greens'))                   return 'salad';
  if (s.includes('soup'))                                             return 'soup';
  if (s.includes('side') || s.includes('grain') || s.includes('rice')) return 'sides';
  if (s.includes('beverage') || s.includes('drink'))                 return 'beverage';
  if (s.includes('bakery') || s.includes('dessert') || s.includes('pastry')) return 'bakery';
  if (s.includes('breakfast') || s.includes('egg') || s.includes('waffle')) return 'breakfast';
  if (s.includes('pizza'))                                            return 'pizza';
  return 'entree';
}

function tuftsParseFood(food, mealPeriod) {
  const n = food.rounded_nutrition_info ?? {};
  const foodIcons = food.icons?.food_icons ?? [];

  const tagSet = new Set();
  const allergens = [];

  for (const icon of foodIcons) {
    const slug     = (icon.slug ?? '').toLowerCase();
    const helpText = icon.help_text ?? '';
    // behavior === 1 and help_text starts with "Contains" → allergen
    if (icon.behavior === 1 || helpText.toLowerCase().startsWith('contains')) {
      const allergen = tuftsMapAllergen(slug);
      if (allergen) allergens.push(allergen);
    } else {
      const tags = tuftsMapTag(slug, helpText);
      if (tags) tags.forEach(t => tagSet.add(t));
    }
  }

  return {
    id:        `tu_${food.id ?? food.name.replace(/\W+/g, '_').toLowerCase()}`,
    name:      food.name,
    station:   tuftsParseStation(food.food_category),
    stationName: food.food_category || null,
    stations:  food.food_category ? [food.food_category] : [],
    meal:      mealPeriod,
    nutrition: {
      calories: Math.round(n.calories  ?? 0),
      protein:  Math.round(n.g_protein ?? 0),
      carbs:    Math.round(n.g_carbs   ?? 0),
      fat:      Math.round(n.g_fat     ?? 0),
      sodium:   Math.round(n.mg_sodium ?? 0),
      fiber:    Math.round(n.g_fiber   ?? 0),
      sugar:    Math.round(n.g_sugar   ?? 0),
    },
    serving: servingSizeFromParts(
      food.serving_size_info?.serving_size_amount,
      food.serving_size_info?.serving_size_unit,
    ),
    tags:        Array.from(tagSet),
    ingredients: [],
    allergens,
  };
}

// Parses the combined JSON response from /api/tufts.
// The response shape is: { date, slug, meals: { breakfast: [food], lunch: [food], dinner: [food] } }
function tuftsParseLocationPage(json) {
  const meals = { breakfast: [], lunch: [], dinner: [] };
  let data;
  try {
    data = typeof json === 'string' ? JSON.parse(json) : json;
  } catch {
    return { meals, isOpen: false };
  }

  for (const period of ['breakfast', 'lunch', 'dinner']) {
    const foods = data.meals?.[period] ?? [];
    for (const food of foods) {
      if (food?.name) meals[period].push({ ...tuftsParseFood(food, period), position: meals[period].length });
    }
  }

  const isOpen = Object.values(meals).some(arr => arr.length > 0);
  return { meals, isOpen };
}

// ── Tufts config ──────────────────────────────────────────────────────────────

export const TUFTS_CONFIG = {
  locations: {
    carmichael: {
      id:        'carmichael',
      slug:      'carmichael-dining-hall',
      name:      'Carmichael Dining Hall',
      shortName: 'Carmichael',
      allItemsKosher: false,
    },
    dewick: {
      id:        'dewick',
      slug:      'dewick-dining',
      name:      'Dewick-MacPhie Dining Hall',
      shortName: 'Dewick',
      allItemsKosher: false,
    },
  },
  getDiningUrl(slug, dateStr) {
    return `${API_BASE}/api/tufts?slug=${slug}&date=${dateStr}`;
  },
  parseLocationPage: tuftsParseLocationPage,
};

// ── Boston University config ──────────────────────────────────────────────────

// /api/bu serves parsed JSON, { meals, isOpen, hours }, for one hall and one date (see src/services/buParse.js).
function buParseLocationPage(text) {
  let data;
  try {
    data = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    return { meals: { breakfast: [], lunch: [], dinner: [] }, isOpen: false };
  }
  return { meals: data.meals ?? { breakfast: [], lunch: [], dinner: [] }, isOpen: !!data.isOpen, hours: data.hours ?? {} };
}

export const BU_CONFIG = {
  locations: {
    warren:   { id: 'warren',   slug: 'warren',   name: 'Fresh Food Co. at Warren Towers',   shortName: 'Warren',   allItemsKosher: false },
    marciano: { id: 'marciano', slug: 'marciano', name: 'Fresh Food Co. at Marciano Commons', shortName: 'Marciano', allItemsKosher: false },
    west:     { id: 'west',     slug: 'west',     name: 'Fresh Food Co. at West Campus',     shortName: 'West',     allItemsKosher: false },
    granby:   { id: 'granby',   slug: 'granby',   name: 'Fresh Fuel at Granby Commons',      shortName: 'Granby',   allItemsKosher: false },
  },
  getDiningUrl(slug, dateStr) {
    return `${API_BASE}/api/bu?slug=${slug}&date=${dateStr}`;
  },
  parseLocationPage: buParseLocationPage,
};

// ── MIT config (Bon Appétit) ──────────────────────────────────────────────────

// /api/bonappetit serves the same parsed JSON as /api/bu (see src/services/bonAppetitParse.js), so it is read
// the same way. Off until it is turned on in data/universities.js and api/bonappetit.js. McCormick is left
// out while it is closed for renovations (Dec 2026). It is the all-halal hall, so add it back when it reopens.
export const MIT_CONFIG = {
  locations: {
    maseeh:    { id: 'maseeh',    slug: 'the-howard-dining-hall-at-maseeh', name: 'The Howard Dining Hall at Maseeh', shortName: 'Maseeh',     allItemsKosher: false },
    baker:     { id: 'baker',     slug: 'baker',                            name: 'Baker Dining',                     shortName: 'Baker',      allItemsKosher: false },
    newVassar: { id: 'newVassar', slug: 'new-vassar',                       name: 'New Vassar Dining',                shortName: 'New Vassar', allItemsKosher: false },
    next:      { id: 'next',      slug: 'next',                             name: 'Next House Dining',                shortName: 'Next',       allItemsKosher: false },
    simmons:   { id: 'simmons',   slug: 'simmons',                          name: 'Simmons Dining',                   shortName: 'Simmons',    allItemsKosher: false },
  },
  getDiningUrl(slug, dateStr) {
    return `${API_BASE}/api/bonappetit?school=mit&slug=${slug}&date=${dateStr}`;
  },
  parseLocationPage: buParseLocationPage,
};

// ── Emerson and Stonehill configs (Bon Appétit) ───────────────────────────────

// One full dining hall each. Both are off, see api/bonappetit.js for why.
export const EMERSON_CONFIG = {
  locations: {
    diningCenter: { id: 'diningCenter', slug: 'dining-center', name: 'Emerson Dining Center', shortName: 'Dining Center', allItemsKosher: false },
  },
  getDiningUrl(slug, dateStr) {
    return `${API_BASE}/api/bonappetit?school=emerson&slug=${slug}&date=${dateStr}`;
  },
  parseLocationPage: buParseLocationPage,
};

export const STONEHILL_CONFIG = {
  locations: {
    commons: { id: 'commons', slug: 'commons', name: 'The Commons', shortName: 'Commons', allItemsKosher: false },
  },
  getDiningUrl(slug, dateStr) {
    return `${API_BASE}/api/bonappetit?school=stonehill&slug=${slug}&date=${dateStr}`;
  },
  parseLocationPage: buParseLocationPage,
};

// ── UC Berkeley config ────────────────────────────────────────────────────────

// /api/berkeley serves the same parsed JSON as /api/bu (see src/services/berkeleyParse.js). The four residential
// dining commons. Café 3 has a kosher station, but not every dish there is kosher, so allItemsKosher stays off
// and dishes carry Cal Dining's own kosher label.
export const BERKELEY_CONFIG = {
  locations: {
    cafe3:      { id: 'cafe3',      slug: 'cafe-3',     name: 'Café 3',                       shortName: 'Café 3',     allItemsKosher: false },
    crossroads: { id: 'crossroads', slug: 'crossroads', name: 'Crossroads',                   shortName: 'Crossroads', allItemsKosher: false },
    clarkKerr:  { id: 'clarkKerr',  slug: 'clark-kerr', name: 'Clark Kerr Campus',            shortName: 'Clark Kerr', allItemsKosher: false },
    foothill:   { id: 'foothill',   slug: 'foothill',   name: 'Foothill',                     shortName: 'Foothill',   allItemsKosher: false },
  },
  getDiningUrl(slug, dateStr) {
    return `${API_BASE}/api/berkeley?slug=${slug}&date=${dateStr}`;
  },
  parseLocationPage: buParseLocationPage,
};

// ── University router ─────────────────────────────────────────────────────────

// Locations a student can actually pick. Excludes any table that gets merged
// into another, since those have no standalone entry in the fetched menu.
export function getSelectableLocations(config) {
  return Object.fromEntries(
    Object.entries(config.locations).filter(([, loc]) => !loc.mergeInto)
  );
}

// Design-only campus (see data/universities.js). Null in every release build.
const DEMO_CONFIG = (typeof import.meta.env !== 'undefined' && import.meta.env.VITE_UI_MOCK) ? {
  locations: {
    north:   { id: 'north',   name: 'North Hall',  shortName: 'North Hall' },
    commons: { id: 'commons', name: 'The Commons', shortName: 'Commons' },
  },
} : null;

export function getUniversityConfig(universityId) {
  if (DEMO_CONFIG && universityId === 'demo') return DEMO_CONFIG;
  switch (universityId) {
    case 'tufts':    return TUFTS_CONFIG;
    case 'bu':       return BU_CONFIG;
    case 'mit':      return MIT_CONFIG;
    case 'emerson':  return EMERSON_CONFIG;
    case 'stonehill': return STONEHILL_CONFIG;
    case 'uc-berkeley': return BERKELEY_CONFIG;
    case 'brandeis':
    default:         return BRANDEIS_CONFIG;
  }
}

export const fetchTuftsMenu = (dateStr = null) => fetchDiningMenu(TUFTS_CONFIG, dateStr);
