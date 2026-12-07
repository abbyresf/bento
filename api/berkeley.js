// Vercel serverless function: UC Berkeley dining menus.
//
// Route: /api/berkeley?slug=cafe-3&date=YYYY-MM-DD
// Source: https://dining.berkeley.edu/wp-content/uploads/menus-exportimport/<Hall>_<YYYYMMDD>.xml
//
// Cal Dining publishes one ~200 KB XML file per hall per day, about a week ahead. A date with no file yet
// answers 404, served here as a closed day and never cached, since the file may still appear. Parsed JSON is
// cached in menu_cache the same way as api/bu.js and api/bonappetit.js.
//
// robots.txt on dining.berkeley.edu is empty (Dec 2026). Off until `BERKELEY_LIVE` is true, together with
// `available` in src/data/universities.js, BERKELEY_LIVE in api/health.js and the halls in warm-menu-cache.yml.

import { createClient } from '@supabase/supabase-js';
import { parseBerkeleyMenu } from '../src/services/berkeleyParse.js';

const CACHE_FRESH_SECONDS = 6 * 3600;
const CACHE_STALE_SECONDS = 36 * 3600;
const UNIVERSITY = 'uc-berkeley';
export const BERKELEY_LIVE = false;

// Bento's hall slug to the name in Cal Dining's file names. The four residential dining commons only.
export const BERKELEY_FILES = {
  'cafe-3': 'Cafe_3',
  crossroads: 'Crossroads',
  'clark-kerr': 'Clark_Kerr_Campus',
  foothill: 'Foothill',
};

const CLOSED = JSON.stringify({ meals: { breakfast: [], lunch: [], dinner: [] }, isOpen: false, hours: {} });

function getSupabaseAdmin() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

async function pruneOldCache(admin) {
  const cutoff = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  try {
    await admin.from('menu_cache').delete().eq('university', UNIVERSITY).lt('date', cutoff)
      .abortSignal(AbortSignal.timeout(5000));
  } catch { /* housekeeping, never fails a menu request */ }
}

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const slug = url.searchParams.get('slug');
  const dateParam = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
  const bust = url.searchParams.get('bust') === 'true';

  if (!BERKELEY_LIVE) return res.status(404).json({ error: 'Unknown school' });
  if (!slug || !Object.hasOwn(BERKELEY_FILES, slug)) return res.status(400).json({ error: 'Unknown dining location' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return res.status(400).json({ error: 'Bad date' });

  const admin = getSupabaseAdmin();

  let cached = null;
  if (admin && !bust) {
    try {
      const { data } = await admin
        .from('menu_cache')
        .select('html_content, fetched_at')
        .eq('university', UNIVERSITY).eq('slug', slug).eq('date', dateParam)
        .abortSignal(AbortSignal.timeout(3000))
        .single();
      cached = data;
    } catch { /* database unreachable or slow: fetch instead */ }
  }

  const cachedAge = cached ? (Date.now() - new Date(cached.fetched_at).getTime()) / 1000 : null;
  const cachedIsParsed = typeof cached?.html_content === 'string' && cached.html_content.trimStart().startsWith('{');

  function send(payload, state, maxAge = 3600) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', `s-maxage=${maxAge}, stale-while-revalidate=86400`);
    res.setHeader('X-Cache', state);
    return res.status(200).send(payload);
  }

  if (cachedIsParsed && cachedAge < CACHE_FRESH_SECONDS) return send(cached.html_content, 'HIT');
  if (cachedIsParsed && cachedAge < CACHE_STALE_SECONDS) return send(cached.html_content, 'STALE');

  try {
    const file = `${BERKELEY_FILES[slug]}_${dateParam.replace(/-/g, '')}.xml`;
    const upstream = await fetch(`https://dining.berkeley.edu/wp-content/uploads/menus-exportimport/${file}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Bento/1.0; +https://www.bentodining.com)',
        'Accept': 'application/xml,text/xml',
      },
      signal: AbortSignal.timeout(25000),
    });
    // No file for that day yet. Short edge cache, nothing in menu_cache.
    if (upstream.status === 404) return send(CLOSED, 'NOT-PUBLISHED', 600);
    if (!upstream.ok) throw new Error(`Cal Dining answered ${upstream.status}`);
    const xml = await upstream.text();

    let payload;
    try {
      if (!xml.includes('<EatecExchange')) throw new Error('not an Eatec export');
      payload = JSON.stringify(parseBerkeleyMenu(xml));
    } catch (err) {
      // A parse failure is never cached, or one bad fetch would poison the menu until it expired.
      console.error('berkeley menu parse failed:', err?.message);
      if (cachedIsParsed) return send(cached.html_content, 'STALE-PARSE-FAIL');
      return res.status(502).json({ error: 'Could not read the dining menu.' });
    }

    if (admin) {
      // Awaited on purpose: a serverless function is frozen once it responds.
      const { error } = await admin.from('menu_cache').upsert(
        { university: UNIVERSITY, slug, date: dateParam, html_content: payload, fetched_at: new Date().toISOString() },
        { onConflict: 'university,slug,date' },
      );
      if (error) console.error('menu_cache write failed:', error.message);
      await pruneOldCache(admin);
    }
    return send(payload, 'MISS');
  } catch (err) {
    if (cachedIsParsed) return send(cached.html_content, 'STALE-FALLBACK');
    return res.status(502).json({ error: 'Failed to fetch dining data', detail: err.message });
  }
}
