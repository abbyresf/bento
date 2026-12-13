// Checks migration 082's SQL against src/lib/pulseBuild.js on the same rows.
// Runs migrations 081 and 082 in PGlite (Postgres in WebAssembly), fills
// random data, and asserts the database totals equal the JS builders' for 7,
// 30 and 90 days, plus the access check and overview counts.
//
//   npm i --no-save @electric-sql/pglite@0.2
//   TZ=America/New_York node scripts/check-pulse-sql.mjs
//
// Run it after changing either side. SEED=<n> varies the data.

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const repo = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const B = await import(`${repo}/src/lib/pulseBuild.js`);

// Seeded random, so a failure reproduces.
let seed = Number(process.env.SEED ?? 7);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = a => a[Math.floor(rnd() * a.length)];

const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create table public.profiles (id uuid primary key, university text, research_cohort boolean not null default false, is_installed boolean, installed_at timestamptz);
  create table auth.users (id uuid primary key, created_at timestamptz not null);
  create table public.admin_users (user_id uuid, university text, is_super_admin boolean, is_active boolean);
  create table public.meal_history (id bigserial primary key, user_id uuid, confirmed_at timestamptz, meal_date date, meal_type text, dining_hall text, items jsonb);
  create table public.dietary_restrictions (user_id uuid, vegan boolean, vegetarian boolean, gluten_free boolean, dairy_free boolean, nut_free boolean, halal boolean, kosher boolean);
`);
await db.exec(readFileSync(`${repo}/supabase/migrations/081_menu_log.sql`, 'utf8'));
await db.exec(readFileSync(`${repo}/supabase/migrations/082_pulse_scale.sql`, 'utf8'));
await db.exec(readFileSync(`${repo}/supabase/migrations/086_pulse_custom_range.sql`, 'utf8'));
await db.exec(readFileSync(`${repo}/supabase/migrations/087_pulse_registered_by.sql`, 'utf8'));

const admin = randomUUID(), outsider = randomUUID();
await db.query(`insert into admin_users values ($1, 'brandeis', false, true), ($2, 'tufts', false, true)`, [admin, outsider]);

const DISHES = ['Baked Cod', 'Steamed White Rice', 'Caesar Salad', 'Grilled Chicken Breast', 'Lentil Soup', 'Fruit Cup', 'Tofu Scramble'];
const HALLS = ['Sherman', 'Usdan', 'Kosher', null];
const MEALS = ['breakfast', 'lunch', 'dinner'];
const now = Date.now();
const localDate = B.localDate;

const students = [];
for (let i = 0; i < 400; i++) {
  const id = randomUUID();
  const uni = i < 360 ? 'brandeis' : 'tufts';
  const cohort = i % 37 === 0;
  // Signed up somewhere in the last 100 days; installed some time after, or
  // installed with no time recorded (counts throughout).
  const joined = now - rnd() * 100 * 86400000;
  const installed = rnd() < 0.5;
  const installedAt = installed && rnd() < 0.8 ? joined + rnd() * (now - joined) : null;
  students.push({ id, uni, cohort, joined, installed, installedAt });
  await db.query(`insert into auth.users values ($1,$2)`, [id, new Date(joined).toISOString()]);
  await db.query(`insert into profiles values ($1,$2,$3,$4,$5)`,
    [id, uni, cohort, installed, installedAt && new Date(installedAt).toISOString()]);
  if (rnd() < 0.7) await db.query(`insert into dietary_restrictions values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, rnd() < .1, rnd() < .3, rnd() < .1, rnd() < .1, rnd() < .05, rnd() < .05, rnd() < .2]);
}

const rows = [];
for (let i = 0; i < 9000; i++) {
  const st = pick(students);
  const t = new Date(now - rnd() * 75 * 86400000);
  const meal = pick(MEALS);
  const n = 1 + Math.floor(rnd() * 4);
  const items = [];
  for (let k = 0; k < n; k++) {
    const it = { name: pick(DISHES), meal };
    const sv = rnd(); if (sv < 0.15) it.servings = 2; else if (sv < 0.2) it.servings = '3'; else if (sv < 0.25) it.servings = 0.5;
    if (rnd() < 0.6) it.consumed = pick([0, 0.25, 0.5, 0.75, 1, 1.2, -0.1]);
    if (rnd() < 0.8) it.nutrition = { calories: Math.round(50 + rnd() * 400) };
    items.push(it);
  }
  if (rnd() < 0.03) items.push({ name: '', consumed: 0.5 });
  const row = {
    user_id: st.id, confirmed_at: t.toISOString(), meal_date: localDate(t.toISOString()),
    meal_type: rnd() < 0.1 ? null : meal, dining_hall: pick(HALLS), items,
  };
  rows.push({ ...row, uni: st.uni, cohort: st.cohort });
  await db.query(`insert into meal_history (user_id, confirmed_at, meal_date, meal_type, dining_hall, items) values ($1,$2,$3,$4,$5,$6)`,
    [row.user_id, row.confirmed_at, row.meal_date, row.meal_type, row.dining_hall, JSON.stringify(row.items)]);
}

// Menu log for the last 40 days.
const menuRows = [];
for (let d = 0; d < 40; d++) {
  const date = localDate(new Date(now - d * 86400000).toISOString());
  for (const hall of ['Sherman', 'Usdan', 'Kosher']) for (const meal of MEALS) for (const name of DISHES) {
    if (rnd() < 0.5) continue;
    menuRows.push({ date, hall, meal, name });
    await db.query(`insert into menu_log (university, date, hall, meal, item_name) values ('brandeis',$1,$2,$3,$4)`, [date, hall, meal, name]);
  }
}

async function call(uid, sql, params) {
  await db.exec(`select set_config('test.uid', '${uid ?? ''}', false)`);
  return (await db.query(sql, params)).rows[0];
}

// ── Access ──
for (const [uid, label] of [[null, 'signed out'], [outsider, 'other school']]) {
  await assert.rejects(call(uid, `select public.pulse_meal_analytics('brandeis', 30) as j`), /unauthorized/, label);
}

const close = (a, b, path) => {
  if (typeof a === 'number' && typeof b === 'number') {
    assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)), `${path}: ${a} vs ${b}`);
  } else if (Array.isArray(a)) {
    assert.equal(a.length, b?.length, `${path}: length`);
    a.forEach((x, i) => close(x, b[i], `${path}[${i}]`));
  } else if (a && typeof a === 'object') {
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b ?? {}).sort(), `${path}: keys`);
    for (const k of Object.keys(a)) close(a[k], b[k], `${path}.${k}`);
  } else {
    assert.equal(a, b, path);
  }
};
const by = (...keys) => (x, y) => { for (const k of keys) { const c = String(x[k]).localeCompare(String(y[k])); if (c) return c; } return 0; };

// A custom range (migration 086): local midnight 40 days ago up to local
// midnight 20 days ago, as the dashboard's picker sends it.
const midnight = ago => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ago); return d.getTime(); };
const custom = { days: 20, start: midnight(40), end: midnight(20) };

for (const win of [{ days: 7 }, { days: 30 }, { days: 90 }, custom]) {
  const { days } = win;
  const label = win.start ? 'custom' : `d${days}`;
  const j = win.start
    ? (await call(admin, `select public.pulse_meal_analytics('brandeis', $1, 'America/New_York', $2, $3) as j`,
        [days, new Date(win.start).toISOString(), new Date(win.end).toISOString()])).j
    : (await call(admin, `select public.pulse_meal_analytics('brandeis', $1) as j`, [days])).j;
  const end = win.end ?? now;
  const start = win.start ?? now - days * 86400000;
  const prev = start - (end - start);
  const last = end - 1;
  const S = B.fromServer(j, days, last);

  const scoped = rows.filter(r => r.uni === 'brandeis' && !r.cohort
    && Date.parse(r.confirmed_at) >= prev && Date.parse(r.confirmed_at) < end);
  const cur = scoped.filter(r => Date.parse(r.confirmed_at) >= start);
  const prv = scoped.filter(r => Date.parse(r.confirmed_at) < start);

  const since = localDate(new Date(start).toISOString());
  const today = localDate(new Date(last).toISOString());
  const appear = {};
  for (const m of menuRows) {
    if (m.date < since || m.date > today) continue;
    (appear[`${m.name}|${m.hall}|${m.meal}`] ??= { item_name: m.name, hall: m.hall, meal: m.meal, dates: [] }).dates.push(m.date);
  }

  const J = {
    engagement: B.buildEngagement(cur),
    mealSplit: B.buildMealSplit(cur),
    topItems: B.buildTopItems(cur),
    waste: B.buildWaste(cur),
    prevWaste: B.buildWaste(prv),
    dishes: B.buildDishes(cur),
    forecast: B.buildForecast(cur, days, last),
    traffic: B.buildTraffic(cur),
    menu: B.buildMenuStats(Object.values(appear), cur),
    dayOfWeek: B.buildDayOfWeek(cur, days, last),
    halls: B.buildHalls(cur),
  };

  // Orders that are ties or unspecified in one path are normalised.
  const norm = o => ({
    ...o,
    topItems: [...o.topItems].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    waste: { ...o.waste, items: undefined, allItems: [...o.waste.allItems].sort(by('name')) },
    prevWaste: { ...o.prevWaste, items: undefined, allItems: [...o.prevWaste.allItems].sort(by('name')) },
    dishes: [...o.dishes].sort(by('name', 'hall', 'meal')),
    forecast: [...o.forecast].sort(by('weekday', 'meal', 'hall')),
    menu: [...o.menu].sort(by('name', 'hall', 'meal')),
    halls: [...o.halls].sort(by('hall')),
  });
  // topItems: JS keeps the first 10 by count; ties at the cut can differ, so compare counts only.
  const a = norm(S), b = norm(J);
  close(a.topItems.map(t => t.count), b.topItems.map(t => t.count), `${label}.topItems`);
  delete a.topItems; delete b.topItems;
  close(a, b, label);
  console.log(`${label}: ok  plates=${cur.length} measured=${S.waste.platesMeasured} dishes=${S.dishes.length} menu=${S.menu.length}`);
}

// Overview and dietary.
const ov = (await call(admin, `select public.pulse_overview('brandeis', 30) as j`)).j;
const mine = students.filter(s => s.uni === 'brandeis' && !s.cohort);
const st = now - 30 * 86400000, pv = now - 60 * 86400000;
const r30 = rows.filter(r => r.uni === 'brandeis' && !r.cohort);
const cur = r30.filter(r => Date.parse(r.confirmed_at) >= st), prv = r30.filter(r => Date.parse(r.confirmed_at) >= pv && Date.parse(r.confirmed_at) < st);
assert.equal(ov.totalStudents, mine.length);
assert.equal(ov.installedStudents, mine.filter(x => x.installed).length);
assert.equal(ov.meals, cur.length);
assert.equal(ov.active, new Set(cur.map(r => r.user_id)).size);
assert.equal(ov.prevMeals, prv.length);
assert.equal(ov.prevActive, new Set(prv.map(r => r.user_id)).size);
const ovc = (await call(admin, `select public.pulse_overview('brandeis', 1, $1, $2) as j`,
  [new Date(custom.start).toISOString(), new Date(custom.end).toISOString()])).j;
{
  const span = custom.end - custom.start;
  const c = r30.filter(r => Date.parse(r.confirmed_at) >= custom.start && Date.parse(r.confirmed_at) < custom.end);
  const p = r30.filter(r => Date.parse(r.confirmed_at) >= custom.start - span && Date.parse(r.confirmed_at) < custom.start);
  assert.equal(ovc.meals, c.length);
  assert.equal(ovc.active, new Set(c.map(r => r.user_id)).size);
  assert.equal(ovc.prevMeals, p.length);
  assert.equal(ovc.prevActive, new Set(p.map(r => r.user_id)).size);
  // 087: registered and installed as of the range's end.
  const reg = mine.filter(x => x.joined < custom.end);
  assert.ok(reg.length < mine.length, 'test data should have students who joined after the range');
  assert.equal(ovc.totalStudents, reg.length);
  assert.equal(ovc.installedStudents, reg.filter(x => x.installed && (x.installedAt == null || x.installedAt < custom.end)).length);
  assert.equal(ovc.registeredAsOfEnd, true);
  await assert.rejects(call(admin, `select public.pulse_overview('brandeis', 1, $2, $1) as j`,
    [new Date(custom.start).toISOString(), new Date(custom.end).toISOString()]), /invalid window/);
  console.log('custom overview: ok', ovc);
}
const diet = (await call(admin, `select public.pulse_dietary('brandeis') as j`)).j;
assert.ok(diet.total > 0 && diet.total <= mine.length);
console.log('overview + dietary: ok', ov, diet.total);
