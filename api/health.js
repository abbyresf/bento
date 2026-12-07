// Health check for all dining locations — fetches directly from upstream sources
// and logs results to menu_health_log in Supabase.
//
// GET /api/health          → check all locations, return JSON status
// GET /api/health?bust=true → also bust the dining/tufts/bu cache for degraded locations

import { createClient } from '@supabase/supabase-js';

const BRANDEIS_LOCATIONS = [
  { slug: 'the-farm-table-at-sherman-2', name: 'Farm Table at Sherman' },
  { slug: 'lower-usdan',                 name: 'Usdan Kitchen' },
  { slug: 'the-farm-table-at-sherman',   name: 'Kosher Table at Sherman' },
];

const TUFTS_LOCATIONS = [
  { slug: 'carmichael-dining-hall', name: 'Carmichael' },
  { slug: 'dewick-dining',          name: 'Dewick' },
];

// BU (migration 067). Its feed is a multi-megabyte page that asks crawlers for a 15 second gap, so this checks the
// parsed copy the cache warmer keeps in menu_cache instead of fetching the page again. Set BU_LIVE to true when BU
// is turned on in data/universities.js.
const BU_LOCATIONS = [
  { slug: 'warren',   name: 'Warren Towers' },
  { slug: 'marciano', name: 'Marciano Commons' },
  { slug: 'west',     name: 'West Campus' },
  { slug: 'granby',   name: 'Granby (Fresh Fuel)' },
];
const BU_LIVE = true;

// MIT (Bon Appétit, migration 083), checked from menu_cache the same way. Set MIT_LIVE to true when MIT is turned
// on in data/universities.js and api/bonappetit.js.
const MIT_LOCATIONS = [
  { slug: 'the-howard-dining-hall-at-maseeh', name: 'Maseeh' },
  { slug: 'baker',                            name: 'Baker' },
  { slug: 'new-vassar',                       name: 'New Vassar' },
  { slug: 'next',                             name: 'Next' },
  { slug: 'simmons',                          name: 'Simmons' },
];
const MIT_LIVE = false;

// Emerson and Stonehill (Bon Appétit, migration 084), the same way. Stonehill needs its dining team's yes first.
const EMERSON_LOCATIONS = [{ slug: 'dining-center', name: 'Dining Center' }];
const EMERSON_LIVE = false;
const STONEHILL_LOCATIONS = [{ slug: 'commons', name: 'The Commons' }];
const STONEHILL_LIVE = false;

// UC Berkeley (migration 085). Checked from menu_cache too. Its day is Pacific, see todayPT below.
const BERKELEY_LOCATIONS = [
  { slug: 'cafe-3',     name: 'Café 3' },
  { slug: 'crossroads', name: 'Crossroads' },
  { slug: 'clark-kerr', name: 'Clark Kerr' },
  { slug: 'foothill',   name: 'Foothill' },
];
const BERKELEY_LIVE = false;
const todayPT = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner'];

function getSupabaseAdmin() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function todayET() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

async function checkBrandeis(slug, name, dateStr) {
  const url = `https://www.brandeishospitality.com/locations/${slug}/?date=${dateStr}`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Bento/1.0)', 'Accept': 'text/html' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return { slug, name, university: 'brandeis', status: 'error', error: `HTTP ${res.status}`, item_count: 0 };
    const html = await res.text();
    const hasTabs = html.includes('id="menu-tabs"');
    const itemCount = (html.match(/class="menu-item-li"/g) || []).length;
    const status = !hasTabs ? 'closed' : itemCount === 0 ? 'degraded' : 'ok';
    return { slug, name, university: 'brandeis', status, item_count: itemCount, has_tabs: hasTabs };
  } catch (err) {
    return { slug, name, university: 'brandeis', status: 'error', error: err.message, item_count: 0 };
  }
}

async function checkTufts(slug, name, dateStr) {
  const [y, m, d] = dateStr.split('-');
  try {
    const responses = await Promise.all(
      MEAL_TYPES.map(meal =>
        fetch(`https://tufts.api.nutrislice.com/menu/api/weeks/school/${slug}/menu-type/${meal}/${y}/${m}/${d}/?format=json`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Bento/1.0)', 'Accept': 'application/json' },
          signal: AbortSignal.timeout(12000),
        }).then(r => r.ok ? r.json() : null).catch(() => null)
      )
    );
    // Distinguish "Nutrislice answered, this hall just isn't serving" from
    // "we couldn't reach Nutrislice at all". Without this, a closed hall is
    // indistinguishable from a broken scraper and pages every day it's shut.
    const reachable = responses.some(r => r !== null);
    if (!reachable) {
      return { slug, name, university: 'tufts', status: 'error', error: 'Nutrislice unreachable', item_count: 0 };
    }
    const itemCount = responses.reduce((sum, data) => {
      const day = data?.days?.find(d => d.date === dateStr);
      return sum + (day?.menu_items?.filter(i => i.food?.name).length ?? 0);
    }, 0);
    return { slug, name, university: 'tufts', status: itemCount === 0 ? 'closed' : 'ok', item_count: itemCount };
  } catch (err) {
    return { slug, name, university: 'tufts', status: 'error', error: err.message, item_count: 0 };
  }
}

async function bustCache(admin, result, dateStr) {
  if (!admin || result.status !== 'degraded') return;
  // Delete stale cache entry so the next real request re-fetches fresh.
  //
  // try/catch, not .catch(). A Supabase query builder is thenable but does not
  // implement .catch, so chaining one throws TypeError and takes the whole
  // function down. That bug is why /api/health returned
  // FUNCTION_INVOCATION_FAILED on every invocation, and why nothing alerted
  // when the database went down.
  try {
    await admin
      .from('menu_cache')
      .delete()
      .eq('slug', result.slug)
      .eq('date', dateStr);
  } catch { /* cache busting is best effort */ }
}

// The database was never actually checked here. This endpoint only ever probed
// the dining feeds, so a dead Postgres looked perfectly healthy right up until
// students could not log in.
// Checks the parsed copy the cache warmer keeps in menu_cache, for schools whose feed is not fetched here.
async function checkCached(admin, university, slug, name, dateStr) {
  if (!admin) return { slug, name, university, status: 'error', error: 'Supabase not configured', item_count: 0 };
  try {
    const { data } = await admin
      .from('menu_cache')
      .select('html_content, fetched_at')
      .eq('university', university).eq('slug', slug).eq('date', dateStr)
      .abortSignal(AbortSignal.timeout(5000))
      .single();
    if (!data) return { slug, name, university, status: 'degraded', error: 'No cached menu', item_count: 0 };
    const meals = JSON.parse(data.html_content)?.meals ?? {};
    const itemCount = Object.values(meals).reduce((n, l) => n + (l?.length ?? 0), 0);
    const ageHours = (Date.now() - new Date(data.fetched_at).getTime()) / 3600000;
    if (ageHours > 36) return { slug, name, university, status: 'degraded', error: 'Cached menu is stale', item_count: itemCount };
    return { slug, name, university, status: itemCount === 0 ? 'closed' : 'ok', item_count: itemCount };
  } catch (err) {
    return { slug, name, university, status: 'error', error: err.message, item_count: 0 };
  }
}

async function checkDatabase(admin) {
  if (!admin) return { status: 'error', error: 'Supabase not configured' };
  const started = Date.now();
  try {
    const { error } = await admin
      .from('profiles')
      .select('id', { head: true, count: 'exact' })
      .limit(1)
      .abortSignal(AbortSignal.timeout(8000));
    if (error) return { status: 'error', error: error.message, ms: Date.now() - started };
    return { status: 'ok', ms: Date.now() - started };
  } catch (err) {
    return { status: 'error', error: err.message, ms: Date.now() - started };
  }
}

export default async function handler(req, res) {
  const parsedUrl = new URL(req.url, 'http://localhost');
  const bust = parsedUrl.searchParams.get('bust') === 'true';
  const dateStr = todayET();

  // Liveness mode, for uptime monitors. Checks the database and nothing else.
  //
  // The full check fetches five dining pages from Brandeis and Nutrislice. At a
  // five minute polling interval that is 864 requests a day aimed at someone
  // else's servers, which is rude, slow, and a good way to get the scraper
  // blocked. A monitor only needs to know whether Bento is usable, and that is
  // entirely determined by whether the database answers.
  //
  // Same status contract as the full check: 200 up, 503 down.
  if (parsedUrl.searchParams.get('probe') === 'db') {
    const db = await checkDatabase(getSupabaseAdmin());
    res.setHeader('Cache-Control', 'no-store');
    return res.status(db.status === 'ok' ? 200 : 503)
      .json({ status: db.status === 'ok' ? 'ok' : 'down', database: db });
  }

  // Tufts is paused (13 Oct 2026, see data/universities.js), so its feed is not checked.
  const TUFTS_PAUSED = true;
  const [brandeisResults, tuftsResults, buResults, mitResults, emersonResults, stonehillResults, berkeleyResults] = await Promise.all([
    Promise.all(BRANDEIS_LOCATIONS.map(l => checkBrandeis(l.slug, l.name, dateStr))),
    TUFTS_PAUSED ? Promise.resolve([]) : Promise.all(TUFTS_LOCATIONS.map(l => checkTufts(l.slug, l.name, dateStr))),
    BU_LIVE ? Promise.all(BU_LOCATIONS.map(l => checkCached(getSupabaseAdmin(), 'bu', l.slug, l.name, dateStr))) : Promise.resolve([]),
    MIT_LIVE ? Promise.all(MIT_LOCATIONS.map(l => checkCached(getSupabaseAdmin(), 'mit', l.slug, l.name, dateStr))) : Promise.resolve([]),
    EMERSON_LIVE ? Promise.all(EMERSON_LOCATIONS.map(l => checkCached(getSupabaseAdmin(), 'emerson', l.slug, l.name, dateStr))) : Promise.resolve([]),
    STONEHILL_LIVE ? Promise.all(STONEHILL_LOCATIONS.map(l => checkCached(getSupabaseAdmin(), 'stonehill', l.slug, l.name, dateStr))) : Promise.resolve([]),
    BERKELEY_LIVE ? Promise.all(BERKELEY_LOCATIONS.map(l => checkCached(getSupabaseAdmin(), 'uc-berkeley', l.slug, l.name, todayPT()))) : Promise.resolve([]),
  ]);

  const results = [...brandeisResults, ...tuftsResults, ...buResults, ...mitResults, ...emersonResults, ...stonehillResults, ...berkeleyResults];

  // A single dark hall is normal. Every hall at one school going dark on the
  // same day is far more likely to be a broken parser than a closed campus,
  // so escalate that case even though each location looked merely closed.
  for (const university of ['brandeis', 'tufts', 'bu', 'mit', 'emerson', 'stonehill', 'uc-berkeley']) {
    const forUni = results.filter(r => r.university === university);
    if (forUni.length && forUni.every(r => r.status === 'closed')) {
      forUni.forEach(r => {
        r.status = 'degraded';
        r.error = 'All locations at this university returned no items';
      });
    }
  }

  const admin = getSupabaseAdmin();
  const database = await checkDatabase(admin);

  if (bust && admin && database.status === 'ok') {
    await Promise.all(results.map(r => bustCache(admin, r, dateStr)));
  }

  const checkedAt = new Date().toISOString();
  // Only log when the database answered. Writing to a dead database is what
  // turned a degraded report into a crashed function.
  if (admin && database.status === 'ok') {
    try {
      await admin
        .from('menu_health_log')
        .insert(results.map(r => ({ ...r, date: dateStr, checked_at: checkedAt })));
    } catch { /* logging must never fail the check */ }
  }

  const menusDegraded = results.some(r => r.status === 'error' || r.status === 'degraded');
  const overallStatus = database.status !== 'ok' ? 'down' : menusDegraded ? 'degraded' : 'ok';

  // 503 means Bento is unusable and someone should be woken up. 500 means a
  // dining feed is off and it can wait until morning. A monitor keys on this.
  const code = overallStatus === 'down' ? 503 : overallStatus === 'degraded' ? 500 : 200;

  res.setHeader('Cache-Control', 'no-store');
  res.status(code).json({
    status: overallStatus,
    database,
    checked_at: checkedAt,
    date: dateStr,
    bust_applied: bust,
    locations: results,
  });
}
