/* What Bento says on the Today screen, and how it looks while saying it.
 *
 * A pure function of the moment: what time it is, which meals are confirmed and
 * where the streak stands. No clock reads, no storage, so every line can be
 * tested.
 *
 * Rules, the same ones the reminders follow (api/reminderMessages.js):
 *   1. Never at the student's expense. Nothing here mentions food eaten, food
 *      skipped or a number missed. A streak is about confirming, and the line
 *      says the streak is still going, never that it is in danger.
 *   2. Never promise the food is good. Say the plate is ready.
 *   3. No em dashes, no semicolons, short enough for a bubble.
 */
const GENERIC = [
  'Your plates are ready when you are.',
  'Tap a meal to see what Bento picked.',
  'Hungry? Same.',
  'Plates are built. Go get them.',
  'Confirm a meal and watch the streak grow.',
];

const pick = (list, seed) => list[Math.abs(seed) % list.length];

// A number from a date string, so the line changes daily but not on every render.
const seedOf = (iso) => [...iso].reduce((n, c) => n + c.charCodeAt(0), 0);

/* The quest lines, when any are waiting: a mystery dish picked for you, and a Rainbow plate color. Both show if both are waiting.
 * Returns null when there is nothing to say, so the usual line shows. Names and dishes are the ones the pair chose, so they are
 * cleaned and kept short. */
const tidy = (s, n = 40) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
export function questSays(hints) {
  const list = Array.isArray(hints) ? hints : [];
  const lines = [];
  const mystery = list.find((h) => h.quest_id === 'mystery_plate' && tidy(h.detail));
  if (mystery) lines.push(`${tidy(mystery.friend_name, 20) || 'A buddy'} picked ${tidy(mystery.detail)} for your mystery plate. Work it into a meal today.`);
  const rainbow = list.find((h) => h.quest_id === 'rainbow_plate' && tidy(h.detail));
  if (rainbow) lines.push(`Rainbow plate with ${tidy(rainbow.friend_name, 20) || 'a buddy'}: eat something ${tidy(rainbow.detail, 12).toLowerCase()} today.`);
  return lines.length ? { mood: 'cheer', text: lines.join(' ') } : null;
}

export function bentoSays({ hour, today, confirmed, streak }) {
  const done = ['breakfast', 'lunch', 'dinner'].filter((m) => confirmed?.[m]).length;
  const current = streak?.currentStreak ?? 0;
  const confirmedToday = streak?.lastConfirmedDate === today;
  // A streak is still going only if a meal was confirmed in the last two days (the server forgives one missed day).
  // Without this, someone who last confirmed weeks ago, or never, heard "Your 1-day streak is still going".
  const daysSince = streak?.lastConfirmedDate
    ? Math.round((new Date(`${today}T12:00:00`) - new Date(`${streak.lastConfirmedDate}T12:00:00`)) / 86400000)
    : Infinity;
  const streakLive = current > 0 && daysSince <= 2;

  if (done === 3) {
    return { mood: 'cheer', text: 'All three meals logged. Nice work.' };
  }

  // The streak is alive, nothing has counted today, and it is evening.
  if (streakLive && !confirmedToday && done === 0 && hour >= 17) {
    return { mood: 'happy', text: `Your ${current}-day streak is still going. One tap keeps it.` };
  }

  if (done > 0 && current > 0 && confirmedToday) {
    return { mood: 'cheer', text: `${current} day${current === 1 ? '' : 's'} and counting.` };
  }

  if (done === 0 && hour < 11) {
    return { mood: 'happy', text: 'Morning! Your plates are ready.' };
  }
  if (!confirmed?.lunch && hour >= 11 && hour < 15) {
    return { mood: 'happy', text: "Lunch is up. Plate's ready." };
  }
  if (!confirmed?.dinner && hour >= 16 && hour < 21) {
    return { mood: 'happy', text: "Dinner's coming up. Plate's ready." };
  }
  if (hour >= 22 || hour < 5) {
    return { mood: 'sleepy', text: 'Late one. See you tomorrow.' };
  }
  return { mood: 'happy', text: pick(GENERIC, seedOf(today)) };
}

/* What the "Your voice" card says under the numbers.
 *
 * It is only allowed to say what is true. At a partner school the dining team
 * works with Bento and sees Pulse, so it may say they see what students confirm
 * and rate. Everywhere else the honest claim is the one that is always true:
 * ratings feed the plates Bento builds for that campus. */
export function voiceMessage({ diningPartner, diningTeamName, universityName }) {
  if (diningPartner) {
    return `${diningTeamName ?? 'The dining team'} sees what students confirm and rate. That includes you.`;
  }
  return `Your ratings shape the plates Bento builds for everyone at ${universityName ?? 'your school'}.`;
}
