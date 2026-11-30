// Records what a hall put on the menu, one row per dish, meal and day, for
// Pulse (migration 081). The underscore keeps Vercel from exposing this file
// as a route.
//
// Called after a successful scrape. A rescrape replaces the whole day for that
// hall, so a menu edited after it was first published leaves no stale dishes.
// Every failure is logged and swallowed: a student's menu must never wait on,
// or fail because of, a Pulse table.

const MEALS = ['breakfast', 'lunch', 'dinner'];

/** Rows for menu_log from a parsed menu ({ meals: { breakfast: [...], ... } }). */
export function menuLogRows(parsed, { university, hall, date }) {
  const rows = [];
  const seen = new Set();
  for (const meal of MEALS) {
    for (const item of parsed?.meals?.[meal] ?? []) {
      const name = item?.name?.trim();
      if (!name) continue;
      // A dish listed at two stations is one dish on the menu.
      const key = `${meal}|${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ university, date, hall, meal, item_name: name, station: item.stationName ?? null });
    }
  }
  return rows;
}

export async function logMenu(admin, parsed, where) {
  if (!admin || !where?.hall) return;
  const rows = menuLogRows(parsed, where);
  try {
    const { error: delError } = await admin
      .from('menu_log')
      .delete()
      .eq('university', where.university)
      .eq('hall', where.hall)
      .eq('date', where.date)
      .abortSignal(AbortSignal.timeout(4000));
    if (delError) throw delError;
    if (rows.length === 0) return;   // a closed hall: the day is cleared, nothing to add
    const { error } = await admin
      .from('menu_log')
      .insert(rows)
      .abortSignal(AbortSignal.timeout(4000));
    if (error) throw error;
  } catch (err) {
    // Before migration 081 runs the table does not exist. That is expected and
    // quiet; anything else is worth a line in the logs.
    if (err?.code !== '42P01' && err?.code !== 'PGRST205') {
      console.error('menu_log write failed:', err?.message ?? err);
    }
  }
}
