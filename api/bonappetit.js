// Vercel serverless function: menus from Bon Appétit campus sites.
//
// Route: /api/bonappetit?school=mit&slug=baker&date=YYYY-MM-DD
// Source: https://<school>.cafebonappetit.com/cafe/<slug>/<date>/
//
// One page per hall per date, about 1.5 MB of HTML, with the menu embedded as
// JavaScript objects (see src/services/bonAppetitParse.js). Students are served
// the parsed JSON from menu_cache, never the page itself. As with api/bu.js, the
// hourly warm-menu-cache workflow pays for the scrape, a student only on a cold miss.
//
// A school answers here only when `live` is true. Turn it on together with
// `available` in src/data/universities.js, the line in warm-menu-cache.yml and
// the flag in api/health.js.

import { createClient } from '@supabase/supabase-js';
import { parseBonAppetitPage } from '../src/services/bonAppetitParse.js';

const CACHE_FRESH_SECONDS = 6 * 3600;
const CACHE_STALE_SECONDS = 36 * 3600;

// Each school's site, item id prefix and halls. McCormick (MIT) is left out while it is closed for renovations.
// Only full dining halls are listed. Cafés and grab-and-go counters are left out.
export const BON_APPETIT_SCHOOLS = {
  mit: {
    host: 'mit.cafebonappetit.com',
    prefix: 'mit_',
    slugs: new Set(['the-howard-dining-hall-at-maseeh', 'baker', 'new-vassar', 'next', 'simmons']),
    live: true,
  },
  // Emerson: robots.txt allows the menus. The Dining Center is the only hall that posts them, Cutler-Winn
  // Commons is grab-and-go with no menu. Many daily specials come with no nutrition and are left out.
  emerson: {
    host: 'emerson.cafebonappetit.com',
    prefix: 'em_',
    slugs: new Set(['dining-center']),
    live: true,
  },
  // Stonehill: robots.txt disallows every crawler (`User-agent: *` / `Disallow: /`), but its pages carry no
  // noindex tag, so the block looks like a site default. Launched Dec 2026 on Abigail's call.
  stonehill: {
    host: 'stonehill.cafebonappetit.com',
    prefix: 'sh_',
    slugs: new Set(['commons']),
    live: true,
  },
};

function getSupabaseAdmin() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

async function pruneOldCache(admin, university) {
  const cutoff = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  try {
    await admin.from('menu_cache').delete().eq('university', university).lt('date', cutoff)
      .abortSignal(AbortSignal.timeout(5000));
  } catch { /* housekeeping, never fails a menu request */ }
}

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const university = url.searchParams.get('school');
  const slug = url.searchParams.get('slug');
  const dateParam = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
  const bust = url.searchParams.get('bust') === 'true';

  const school = Object.hasOwn(BON_APPETIT_SCHOOLS, university ?? '') ? BON_APPETIT_SCHOOLS[university] : null;
  if (!school?.live) return res.status(404).json({ error: 'Unknown school' });
  if (!slug || !school.slugs.has(slug)) return res.status(400).json({ error: 'Unknown dining location' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return res.status(400).json({ error: 'Bad date' });

  const admin = getSupabaseAdmin();

  let cached = null;
  if (admin && !bust) {
    try {
      const { data } = await admin
        .from('menu_cache')
        .select('html_content, fetched_at')
        .eq('university', university).eq('slug', slug).eq('date', dateParam)
        .abortSignal(AbortSignal.timeout(3000))
        .single();
      cached = data;
    } catch { /* database unreachable or slow: scrape instead */ }
  }

  const cachedAge = cached ? (Date.now() - new Date(cached.fetched_at).getTime()) / 1000 : null;
  const cachedIsParsed = typeof cached?.html_content === 'string' && cached.html_content.trimStart().startsWith('{');

  function send(payload, state) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    res.setHeader('X-Cache', state);
    return res.status(200).send(payload);
  }

  if (cachedIsParsed && cachedAge < CACHE_FRESH_SECONDS) return send(cached.html_content, 'HIT');
  if (cachedIsParsed && cachedAge < CACHE_STALE_SECONDS) return send(cached.html_content, 'STALE');

  try {
    const upstream = await fetch(`https://${school.host}/cafe/${slug}/${dateParam}/`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Bento/1.0; +https://www.bentodining.com)',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(25000),
    });
    if (!upstream.ok) throw new Error(`${school.host} answered ${upstream.status}`);
    const html = await upstream.text();

    let payload;
    try {
      payload = JSON.stringify(parseBonAppetitPage(html, { prefix: school.prefix }));
    } catch (err) {
      // A parse failure is never cached, or one bad scrape would poison the menu until it expired.
      console.error(`${university} menu parse failed:`, err?.message);
      if (cachedIsParsed) return send(cached.html_content, 'STALE-PARSE-FAIL');
      return res.status(502).json({ error: 'Could not read the dining menu.' });
    }

    if (admin) {
      // Awaited on purpose: a serverless function is frozen once it responds.
      const { error } = await admin.from('menu_cache').upsert(
        { university, slug, date: dateParam, html_content: payload, fetched_at: new Date().toISOString() },
        { onConflict: 'university,slug,date' },
      );
      if (error) console.error('menu_cache write failed:', error.message);
      await pruneOldCache(admin, university);
    }
    return send(payload, 'MISS');
  } catch (err) {
    if (cachedIsParsed) return send(cached.html_content, 'STALE-FALLBACK');
    return res.status(502).json({ error: 'Failed to fetch dining data', detail: err.message });
  }
}
