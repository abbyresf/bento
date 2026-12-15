/* The shorter setup's steps, decided by the picks on "What brings you here?".
 * - Hit my goals or Train for a sport adds the body details (skippable) and, with them, the review of targets.
 * - Dietary restrictions and allergies are always asked. They were behind "Eat safely", so a student with a peanut
 *   allergy who picked only "Hit my goals" was never asked (13 Dec 2026). Safety is not a goal you opt into.
 * - Rate a few staples and Foods you like are always offered, both optional.
 * - The research study question stays wherever the app asks it today (the iPhone app). */
export const DETAIL_STEPS = ['basics', 'activity', 'goals'];

/* The longest path this person could still take. Used for the progress bar before "What brings you here?" is
 * answered, so the bar only ever moves forward: it shrinks the remaining steps when picks drop the body details,
 * and never adds steps the person was not told about. */
export function longestSetup({ research = false } = {}) {
  return setupSteps({ why: ['goals'], research });
}

export function setupSteps({ why = [], detailsSkipped = false, research = false }) {
  const withDetails = (why.includes('goals') || why.includes('sport')) && !detailsSkipped;
  return [
    'university', 'why',
    ...(withDetails ? DETAIL_STEPS : []),
    'dietary',
    'swipe', 'likes',
    ...(research ? ['study'] : []),
    ...(withDetails ? ['review'] : []),
  ];
}
