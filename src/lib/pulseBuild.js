/**
 * Pulse analytics as pure functions over meal_history rows.
 *
 * Two callers. The browser path in pulseDb.js runs them over rows it reads
 * itself; that path only works for a few hundred students and stays as the
 * fallback until migration 082 is live. The database path,
 * pulse_meal_analytics(), does the same arithmetic in SQL and hands back
 * totals, and fromServer() below turns those into the same shapes. The tests
 * in scripts/check-pulse-sql.mjs hold the two to the same answers.
 *
 * Dates, weekdays and hours are in the runtime's local time zone. Pulse runs
 * in a browser on campus, and the database function is given the school's
 * zone, so both read the same clock.
 */

// YYYY-MM-DD in local time.
export function localDate(iso) {
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// A student who takes two scoops has taken two servings. Everything below
// counts servings rather than rows, because a half-eaten double portion is
// twice the waste of a half-eaten single.
export const servingsOf = item => {
  const n = Number(item?.servings);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
};

export function buildEngagement(rows) {
  const byDate = {};
  for (const row of rows) {
    const date = localDate(row.confirmed_at);
    if (!byDate[date]) byDate[date] = { date, meals: 0, users: new Set() };
    byDate[date].meals += 1;
    byDate[date].users.add(row.user_id);
  }
  return Object.values(byDate)
    .map(d => ({ date: d.date, meals: d.meals, users: d.users.size }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function buildMealSplit(rows) {
  const counts = { breakfast: 0, lunch: 0, dinner: 0 };
  for (const row of rows) {
    const type = row.meal_type ?? row.items?.[0]?.meal;
    if (type && counts[type] !== undefined) counts[type]++;
  }
  return Object.entries(counts)
    .filter(([, v]) => v > 0)
    .map(([name, value]) => ({ name: name.charAt(0).toUpperCase() + name.slice(1), value }));
}

export function buildTopItems(rows) {
  const counts = {};
  for (const row of rows) {
    for (const item of row.items ?? []) {
      if (!item?.name) continue;
      counts[item.name] = (counts[item.name] ?? 0) + servingsOf(item);
    }
  }
  return Object.entries(counts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
}

/**
 * Plate waste, per dish.
 *
 * `consumed` is a fraction of what the student took, written by the rating
 * sheet after a meal. Only items a student actually answered for carry it, so
 * an item with no `consumed` is not waste of zero -- it is unmeasured, and is
 * excluded from every number here. Mixing the two would make the halls look
 * better the less anyone reported.
 *
 * The ranking is by servings left, not by percentage. A dish 40% wasted across
 * 200 servings is a kitchen problem; the same 40% across four servings is
 * noise, and a percentage ranking would put them side by side.
 */
export function buildWaste(rows) {
  const byName = {};
  const hallItems = {};   // hall -> dish -> servings left, for per-hall dollars
  let servingsTaken = 0, servingsWasted = 0, caloriesWasted = 0, platesMeasured = 0;

  for (const row of rows) {
    let measuredOnThisPlate = false;
    for (const item of row.items ?? []) {
      if (typeof item?.consumed !== 'number' || !item.name) continue;
      measuredOnThisPlate = true;

      const s = servingsOf(item);
      const eaten = Math.min(Math.max(item.consumed, 0), 1);
      const wasted = s * (1 - eaten);
      const kcal = item.nutrition?.calories ?? 0;

      const e = byName[item.name] ??= {
        name: item.name, takes: 0, servings: 0, eatenServings: 0,
        wastedServings: 0, wastedCalories: 0,
      };
      e.takes += 1;
      e.servings += s;
      e.eatenServings += s * eaten;
      e.wastedServings += wasted;
      e.wastedCalories += wasted * kcal;

      const hall = (hallItems[row.dining_hall ?? 'Unattributed'] ??= {});
      hall[item.name] = (hall[item.name] ?? 0) + wasted;

      servingsTaken  += s;
      servingsWasted += wasted;
      caloriesWasted += wasted * kcal;
    }
    if (measuredOnThisPlate) platesMeasured += 1;
  }

  const allItems = Object.values(byName)
    .map(e => ({
      name: e.name,
      takes: e.takes,
      servings: e.servings,
      avgEaten: e.servings > 0 ? e.eatenServings / e.servings : 0,
      wastedServings: Math.round(e.wastedServings * 10) / 10,
      wastedCalories: Math.round(e.wastedCalories),
    }))
    .sort((a, b) => b.wastedServings - a.wastedServings);
  // The card lists twelve. Dollar totals need every dish, because each one is
  // priced by its own category.
  const items = allItems.slice(0, 12);

  return {
    platesMeasured,
    platesTotal: rows.length,
    responseRate: rows.length > 0 ? Math.round((platesMeasured / rows.length) * 100) : 0,
    eatenPct: servingsTaken > 0 ? Math.round((1 - servingsWasted / servingsTaken) * 100) : null,
    servingsTaken: Math.round(servingsTaken),
    wastedServings: Math.round(servingsWasted),
    wastedCalories: Math.round(caloriesWasted),
    items,
    allItems,
    hallItems,
  };
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Meals by day of week. Staffing and production are planned per weekday, so a
 * 30-day total answers the wrong question -- "how many Tuesdays' worth of food
 * do we cook" is the one a dining director actually has to answer.
 *
 * Averaged over how many of each weekday fall inside the window, because a
 * 30-day window contains four or five of each and an unaveraged bar chart
 * would show a spike on whichever day happened to land five times.
 */
export function buildDayOfWeek(rows, days) {
  const totals = WEEKDAYS.map(day => ({ day, meals: 0 }));
  for (const row of rows) {
    const d = new Date(row.confirmed_at);
    totals[d.getDay()].meals += 1;
  }

  // How many of each weekday the window actually covers.
  const occurrences = new Array(7).fill(0);
  const start = new Date(Date.now() - (days - 1) * 86400000);
  for (let i = 0; i < days; i++) {
    occurrences[new Date(start.getTime() + i * 86400000).getDay()] += 1;
  }

  return totals.map((t, i) => ({
    ...t,
    avgMeals: occurrences[i] > 0 ? Math.round((t.meals / occurrences[i]) * 10) / 10 : 0,
  }));
}

export const mealOf = row => row.meal_type ?? row.items?.[0]?.meal ?? null;

/**
 * Every dish, split by hall and meal, so the Operations table can filter
 * without another read. One record per (dish, hall, meal). `servings` counts
 * everything taken; the eaten and wasted figures cover only servings a student
 * reported on, same rule as buildWaste.
 */
export function buildDishes(rows) {
  const byKey = {};
  for (const row of rows) {
    const hall = row.dining_hall ?? 'Unattributed';
    const meal = mealOf(row);
    for (const item of row.items ?? []) {
      if (!item?.name) continue;
      const s = servingsOf(item);
      const e = byKey[`${item.name}|${hall}|${meal}`] ??= {
        name: item.name, hall, meal, servings: 0, measured: 0, eaten: 0, wastedServings: 0,
      };
      e.servings += s;
      if (typeof item.consumed === 'number') {
        const eaten = Math.min(Math.max(item.consumed, 0), 1);
        e.measured += s;
        e.eaten += s * eaten;
        e.wastedServings += s * (1 - eaten);
      }
    }
  }
  return Object.values(byKey);
}

/**
 * Plates per weekday, meal and hall, averaged over how many of that weekday
 * the window holds. The Operations forecast scales this pattern to Dining's
 * meals per week, so only the shape matters here, not Bento's volume.
 */
export function buildForecast(rows, days) {
  const occurrences = new Array(7).fill(0);
  const start = new Date(Date.now() - (days - 1) * 86400000);
  for (let i = 0; i < days; i++) occurrences[new Date(start.getTime() + i * 86400000).getDay()] += 1;

  const counts = {};
  for (const row of rows) {
    const meal = mealOf(row);
    if (!meal) continue;
    const key = `${new Date(row.confirmed_at).getDay()}|${meal}|${row.dining_hall ?? 'Unattributed'}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.entries(counts).map(([key, n]) => {
    const [weekday, meal, hall] = key.split('|');
    return { weekday: Number(weekday), meal, hall, avgPlates: occurrences[weekday] ? n / occurrences[weekday] : 0 };
  });
}

/**
 * How often each dish was on the menu, and what share of plates picked it.
 *
 * For a dish at one hall and meal, `plates` counts every Bento plate at that
 * hall and meal on the days the dish was served, and `picks` counts the ones
 * that included it. Both sides are Bento users, so the share is fair even
 * though Bento sees only part of the campus.
 */
export function buildMenuStats(appearances, rows) {
  const platesAt = {};
  const picksAt = {};
  for (const row of rows) {
    const meal = mealOf(row);
    if (!meal || !row.meal_date || !row.dining_hall) continue;
    const slot = `${row.meal_date}|${row.dining_hall}|${meal}`;
    platesAt[slot] = (platesAt[slot] ?? 0) + 1;
    for (const name of new Set((row.items ?? []).map(i => i?.name).filter(Boolean))) {
      picksAt[`${slot}|${name}`] = (picksAt[`${slot}|${name}`] ?? 0) + 1;
    }
  }
  return appearances.map(a => {
    let plates = 0, picks = 0;
    for (const date of a.dates ?? []) {
      const slot = `${date}|${a.hall}|${a.meal}`;
      plates += platesAt[slot] ?? 0;
      picks += picksAt[`${slot}|${a.item_name}`] ?? 0;
    }
    return { name: a.item_name, hall: a.hall, meal: a.meal, services: a.dates?.length ?? 0, plates, picks };
  });
}

/**
 * When students confirm meals, by hall and local hour. A proxy for traffic:
 * most confirm at the table or on the way out, and an offline confirmation
 * keeps the moment it was tapped.
 */
export function buildTraffic(rows) {
  const counts = {};
  for (const row of rows) {
    const hall = row.dining_hall ?? 'Unattributed';
    const hour = new Date(row.confirmed_at).getHours();
    const h = (counts[hall] ??= {});
    h[hour] = (h[hour] ?? 0) + 1;
  }
  return counts;
}

/**
 * Per-hall attribution. Rows confirmed before migration 033 carry no hall and
 * are reported as "Unattributed" rather than folded into a hall that might not
 * have served them.
 */
export function buildHalls(rows) {
  const byHall = {};
  for (const row of rows) {
    const hall = row.dining_hall ?? 'Unattributed';
    const e = byHall[hall] ??= { hall, meals: 0, students: new Set(), taken: 0, eaten: 0 };
    e.meals += 1;
    e.students.add(row.user_id);
    for (const item of row.items ?? []) {
      // Same rule as buildWaste: an unnamed item is not a dish.
      if (typeof item?.consumed !== 'number' || !item.name) continue;
      const s = servingsOf(item);
      e.taken += s;
      e.eaten += s * Math.min(Math.max(item.consumed, 0), 1);
    }
  }
  return Object.values(byHall)
    .map(e => ({
      hall: e.hall,
      meals: e.meals,
      students: e.students.size,
      eatenPct: e.taken > 0 ? Math.round((e.eaten / e.taken) * 100) : null,
    }))
    .sort((a, b) => b.meals - a.meals);
}

// ── From the database ────────────────────────────────────────────────────────

function weekdayOccurrences(days) {
  const occurrences = new Array(7).fill(0);
  const start = new Date(Date.now() - (days - 1) * 86400000);
  for (let i = 0; i < days; i++) occurrences[new Date(start.getTime() + i * 86400000).getDay()] += 1;
  return occurrences;
}

const num = v => Number(v ?? 0);

function wasteFromServer(w) {
  const raw = w?.items ?? [];
  const allItems = raw
    .map(d => ({
      name: d.name,
      takes: num(d.takes),
      servings: num(d.servings),
      avgEaten: num(d.servings) > 0 ? num(d.eaten) / num(d.servings) : 0,
      wastedServings: Math.round(num(d.wasted) * 10) / 10,
      wastedCalories: Math.round(num(d.wastedKcal)),
    }))
    .sort((a, b) => b.wastedServings - a.wastedServings);
  const taken  = raw.reduce((s, d) => s + num(d.servings), 0);
  const wasted = raw.reduce((s, d) => s + num(d.wasted), 0);
  const kcal   = raw.reduce((s, d) => s + num(d.wastedKcal), 0);
  const platesMeasured = num(w?.platesMeasured);
  const platesTotal    = num(w?.platesTotal);
  return {
    platesMeasured,
    platesTotal,
    responseRate: platesTotal > 0 ? Math.round((platesMeasured / platesTotal) * 100) : 0,
    eatenPct: taken > 0 ? Math.round((1 - wasted / taken) * 100) : null,
    servingsTaken: Math.round(taken),
    wastedServings: Math.round(wasted),
    wastedCalories: Math.round(kcal),
    items: allItems.slice(0, 12),
    allItems,
    hallItems: Object.fromEntries(Object.entries(w?.hallItems ?? {}).map(([hall, byName]) => [
      hall, Object.fromEntries(Object.entries(byName).map(([n, v]) => [n, num(v)])),
    ])),
  };
}

/**
 * pulse_meal_analytics() returns totals. This turns them into exactly what the
 * build* functions above produce from rows, so nothing downstream can tell
 * which path ran.
 */
export function fromServer(j, days) {
  const occ = weekdayOccurrences(days);
  const split = j.mealSplit ?? {};

  const traffic = {};
  for (const t of j.traffic ?? []) (traffic[t.hall] ??= {})[t.hour] = num(t.n);

  const dow = WEEKDAYS.map(day => ({ day, meals: 0 }));
  for (const d of j.dowCounts ?? []) dow[d.weekday].meals = num(d.meals);

  return {
    engagement: (j.engagement ?? []).map(e => ({ date: e.date, meals: num(e.meals), users: num(e.users) })),
    mealSplit: ['breakfast', 'lunch', 'dinner']
      .filter(m => num(split[m]) > 0)
      .map(m => ({ name: m.charAt(0).toUpperCase() + m.slice(1), value: num(split[m]) })),
    topItems: (j.topItems ?? []).map(t => ({ name: t.name, count: num(t.count) })),
    waste: wasteFromServer(j.waste),
    prevWaste: wasteFromServer(j.prevWaste),
    dishes: (j.dishes ?? []).map(d => ({
      name: d.name, hall: d.hall, meal: d.meal ?? null,
      servings: num(d.servings), measured: num(d.measured), eaten: num(d.eaten), wastedServings: num(d.wasted),
    })),
    forecast: (j.forecastCounts ?? []).map(f => ({
      weekday: f.weekday, meal: f.meal, hall: f.hall,
      avgPlates: occ[f.weekday] ? num(f.plates) / occ[f.weekday] : 0,
    })),
    traffic,
    menu: j.menu?.length
      ? j.menu.map(m => ({ name: m.name, hall: m.hall, meal: m.meal, services: num(m.services), plates: num(m.plates), picks: num(m.picks) }))
      : null,
    dayOfWeek: dow.map((t, i) => ({
      ...t,
      avgMeals: occ[i] > 0 ? Math.round((t.meals / occ[i]) * 10) / 10 : 0,
    })),
    halls: (j.halls ?? [])
      .map(h => ({
        hall: h.hall,
        meals: num(h.meals),
        students: num(h.students),
        eatenPct: num(h.taken) > 0 ? Math.round((num(h.eaten) / num(h.taken)) * 100) : null,
      }))
      .sort((a, b) => b.meals - a.meals),
  };
}
