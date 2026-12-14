import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from 'react';

// Local date (YYYY-MM-DD) — avoids UTC date rollover after 8pm Eastern
const localDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Per-date meal plan cache: { [YYYY-MM-DD]: { breakfast, lunch, dinner } }
// Stores user's planned items per meal per day so navigation doesn't wipe selections.
// Same rule as the menu cache, and this one matters more: plans are kept for
// 30 days, so a plate built before `serving` existed would never have picked it
// up. Bumped alongside the item shape.
const PLAN_CACHE_KEY = 'bento_meal_plans_v3';
function readPlanCache() {
  try { return JSON.parse(localStorage.getItem(PLAN_CACHE_KEY) || '{}'); } catch { return {}; }
}
function writePlanCache(date, meals) {
  try {
    const cache = readPlanCache();
    const updated = { ...cache, [date]: meals };
    // Trim entries older than 30 days
    const cutoff = localDateStr(new Date(Date.now() - 30 * 86400000));
    Object.keys(updated).forEach(k => { if (k < cutoff) delete updated[k]; });
    localStorage.setItem(PLAN_CACHE_KEY, JSON.stringify(updated));
  } catch { /* storage unavailable in private mode; fall back to defaults */ }
}

import { mealHoursFor, hoursHavePassed } from '../../utils/mealHours';
import { UNIVERSITIES } from '../../data/universities';
import { fetchDiningMenu, getUniversityConfig, getSelectableLocations } from '../../services/menuFetcher';
import { getUserProfile, getNutritionTargets, getDietaryRestrictions, getRecentItemIds, addMealToHistory, removeMealFromHistory, setCachedMenu, getCachedMenu, getCachedMenuAge, incrementStreak, incrementStreakForDate, getStreak, getConfirmedMealsForDate, fetchConfirmedMeals, recordDiningAvailability, flushPendingConfirms, getSession, setMealConsumption } from '../../lib/db';
import { useRatings } from '../../context/RatingsContext';
import { buildPlatePayload, syncWidget, syncWidgetMascot } from '../../lib/widget';
import { readQueue, enqueue, attachExtras, removeEntry, pendingMealsFor, isOfflineError, withTimeout } from '../../lib/pendingConfirms';
import { sumItems, MAX_SERVINGS, formatServing, servingsOf } from '../../utils/servingSize.js';
import BentoLogo from '../common/BentoLogo';
import { getNewBadge } from '../../data/badges';
import { optimizeDay, findAlternatives, findRecommendedAdditions } from '../../utils/mealOptimizer';
import { confirmedPlates, applyConfirmedPlates, hallLocation } from '../../utils/confirmedPlates';
import MealCard from './MealCard';
import DailySummary from './DailySummary';
import DayBox from '../Box/DayBox';
import { boxPrototypeOn } from '../Box/boxPrototype';
import Mascot from '../Mascot/Mascot';
import Closet from '../Mascot/Closet';
import { useOutfit, useDisplayOutfit } from '../../lib/mascotOutfit';
import { useMascotColor } from '../../lib/mascotColor';
import '../Mascot/Mascot.css';
import { bentoSays, questSays } from '../../utils/bentoSays';
import { loadHints, useQuestHints } from '../../lib/duoHints';
import { mealShares, dayTargetsFor, replanMeals, activeMeals } from '../../utils/dayPlan';
import { useSkipBreakfast, useDinnerOut, setSkipBreakfast, setDinnerOut, getSkipBreakfast, isDinnerOut } from '../../lib/mealPrefs';
import { useAthlete, useAthleteAvailable, useLoad, useSnacks, dailyTargetsFor, isAthleteOn, useAthleteExtras, useLoadSource, useWater, waterGoal } from '../../lib/athlete';
import { LoadPicker, SnackSlot, TrainingDayBanner, WaterRow } from './AthleteToday';
import StreakCelebration from '../Streak/StreakCelebration';
import BadgeCelebration from '../Badges/BadgeCelebration';
import RatingSheet from './RatingSheet';
import MenuBrowser from './MenuBrowser';
import LoudToday, { LoudDay } from '../Loud/LoudToday';
import LoudStreak from '../Loud/LoudStreak';
import { loudOn, streakDemo } from '../Loud/loudFlag';
import { likedIdsFrom, withLikes } from '../Loud/likes';
import { useFriends } from '../../lib/friendsStore';
import { hereNow, presenceLine } from '../../data/duo';
import Confetti from './Confetti';
import { haptics } from '../../lib/haptics';
import FeedbackSheet from '../Feedback/FeedbackSheet';
import '../Feedback/FeedbackSheet.css';
import './MealPlan.css';

// Which gap in the day follows each meal (lib/athlete.js SNACK_SLOTS).
const SNACK_SLOT_AFTER = { breakfast: 'morning', lunch: 'afternoon', dinner: 'evening' };

export default function MealPlan({ settingsVersion = 0, onOpenBuddies, onPersonalize }) {
  const [menu, setMenu] = useState(null);
  const [mealPlan, setMealPlan] = useState(null);
  const [selectedLocation, setSelectedLocation] = useState({
    breakfast: 'usdan',
    lunch: 'usdan',
    dinner: 'usdan',
  });
  const locationDefaultApplied = useRef(false);
  const [confirmedMeals, setConfirmedMeals] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('bento_confirmed_meals_v2') || '{}');
      if (stored.date === localDateStr()) return stored.meals;
    } catch { /* localStorage unavailable */ }
    return { breakfast: false, lunch: false, dinner: false };
  });
  const [confirmingMeals, setConfirmingMeals] = useState({ breakfast: false, lunch: false, dinner: false });
  const [loading, setLoading] = useState(true);
  const [planBlocked, setPlanBlocked] = useState(false);
  const [usingCachedData, setUsingCachedData] = useState(null); // null | 'cache' | 'offline'
  const [itemAlternatives, setItemAlternatives] = useState({});
  const [recommendations, setRecommendations] = useState({ breakfast: null, lunch: null, dinner: null });
  const [restrictions, setRestrictions] = useState(null);
  const [streak, setStreak] = useState({ currentStreak: 0, longestStreak: 0, lastConfirmedDate: null });
  const [showStreakCelebration, setShowStreakCelebration] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  // Set when a confirmation could not be saved: { meal, code, message }.
  const [saveError, setSaveError] = useState(null);
  // Meals confirmed with no signal, saved on the phone and waiting to be sent.
  const [pendingMeals, setPendingMeals] = useState(() => pendingMealsFor(localDateStr()));
  const outfit = useOutfit();
  const displayOutfit = useDisplayOutfit();   // today's Twin day costume, if any
  const questHints = useQuestHints();
  const skipBreakfast = useSkipBreakfast();        // a standing choice: no breakfast at the dining hall
  const mascotColor = useMascotColor();
  const [showCloset, setShowCloset] = useState(false);
  const [pendingBadge, setPendingBadge] = useState(null);
  const [newBadge, setNewBadge] = useState(null);
  const [customMeals, setCustomMeals] = useState(() => {
    const today = localDateStr();
    // New per-date cache takes priority
    const cache = readPlanCache();
    if (cache[today]) return cache[today];
    // Fall back to old single-date key for today
    try {
      const stored = JSON.parse(localStorage.getItem('bento_custom_meals_v1') || '{}');
      if (stored.date === today) return stored.meals || { breakfast: null, lunch: null, dinner: null };
    } catch { /* storage unavailable in private mode; nothing to persist */ }
    return { breakfast: null, lunch: null, dinner: null };
  });
  const [confirmedMealIds, setConfirmedMealIds] = useState({ breakfast: null, lunch: null, dinner: null });
  const [university, setUniversity] = useState('brandeis');
  const [pausedSchool, setPausedSchool] = useState(null);   // a school Bento is not live at yet
  const universityRef = useRef('brandeis');
  const [viewDate, setViewDate] = useState(() => localDateStr());
  // Past midnight, someone looking at today should land on the new today, not stay on yesterday.
  // A date they picked on purpose stays put.
  const todayRef = useRef(localDateStr());
  useEffect(() => {
    const roll = () => {
      const now = localDateStr();
      if (now === todayRef.current) return;
      const was = todayRef.current;
      todayRef.current = now;
      setViewDate((prev) => (prev === was ? now : prev));
    };
    const onVisible = () => { if (document.visibilityState === 'visible') roll(); };
    document.addEventListener('visibilitychange', onVisible);
    const t = setInterval(roll, 60000);
    return () => { document.removeEventListener('visibilitychange', onVisible); clearInterval(t); };
  }, []);
  // Which meals Bento plans for the day being viewed: breakfast is off for a student who skips it, and dinner is off on a day
  // they are eating out. The day's targets are shared across the meals that are left.
  const dinnerOut = useDinnerOut(viewDate);
  const shares = useMemo(() => mealShares({ skipBreakfast, dinnerOut }), [skipBreakfast, dinnerOut]);
  const boxOn = useMemo(boxPrototypeOn, []);
  const loud = useMemo(loudOn, []);   // the Loud redesign pilot, off unless switched on (see Loud/loudFlag.js)
  const [loudBrowse, setLoudBrowse] = useState(null);   // the meal whose menu is open from "Change dishes"
  const logAfterBrowse = useRef(null);                    // a meal picked in "Log a meal": log it once its dishes are set
  const [loudMore, setLoudMore] = useState(false);       // the full day plan under the Loud hero
  const [demoStreak, setDemoStreak] = useState(streakDemo);   // development only, see loudFlag.js   // the day box prototype, off unless switched on (see DayBox.jsx)
  // Athlete mode: the day's targets follow that date's training load, and a snack between meals comes out of what is left
  // for the meals not yet decided. With the mode off, or migration 064 missing, both do nothing.
  const athlete = useAthlete();
  const athleteOn = useAthleteAvailable() && athlete.athleteMode;
  const load = useLoad(viewDate);
  const loadSource = useLoadSource(viewDate);
  const extrasOn = useAthleteExtras() && athleteOn;   // week plan and water need migration 069
  const cups = useWater(viewDate);
  const daySnacks = useSnacks(viewDate);
  const snackTotals = useMemo(() => (athleteOn ? Object.values(daySnacks).map((x) => x.totals) : []), [athleteOn, daySnacks]);
  const planInputs = useRef(null);                  // what the last plan was built from, so the meals to come can be planned again
  const replanApplied = useRef({ sig: null });
  const freshPlans = useRef(new WeakSet());          // plans just built from the menu, as opposed to ones the student has tweaked
  // The plates already eaten on one date, { date, plates: { meal: { items, hall } } } (utils/confirmedPlates.js). A plan built
  // from the menu has them put back, so a confirmed meal shows what was eaten and the meals to come are planned around it.
  const eatenRef = useRef({ date: null, plates: {} });
  const withEaten = useCallback((plan, date) => {
    if (eatenRef.current.date !== date) return plan;
    return applyConfirmedPlates(plan, eatenRef.current.plates);
  }, []);
  // Remembers what was eaten on a date, puts it into the plan showing now, and points each eaten meal's hall picker at the
  // hall it was eaten at.
  const rememberEaten = useCallback((date, plates) => {
    eatenRef.current = { date, plates };
    if (viewDateRef.current !== date) return;
    setMealPlan((prev) => withEaten(prev, date));
    const locations = planInputs.current?.menu?.locations;
    setSelectedLocation((prev) => {
      let next = prev;
      for (const [meal, plate] of Object.entries(plates)) {
        const loc = hallLocation(locations, plate.hall);
        if (loc && prev[meal] !== loc) next = { ...next, [meal]: loc };
      }
      return next;
    });
  }, [withEaten]);
  // Builds a day's plan, with the meals this student eats, and remembers the inputs for planning around a decided meal.
  const planDay = useCallback((menuData, targets, fetchedRestrictions, recentItems, date) => {
    planInputs.current = { menu: menuData, targets, restrictions: fetchedRestrictions, recent: recentItems };
    const plan = withEaten(optimizeDay(menuData, dailyTargetsFor(targets, date), fetchedRestrictions, recentItems,
      mealShares({ skipBreakfast: getSkipBreakfast(), dinnerOut: isDinnerOut(date) }), planRatings(menuData), { fuel: isAthleteOn() }), date);
    freshPlans.current.add(plan);
    return plan;
  }, [withEaten]);
  const [dateLoading, setDateLoading] = useState(false);
  // The date whose menu failed to load, or null. Held as a date rather than a
  // boolean so a stale failure cannot leak onto a day that loaded fine.
  const [dateError, setDateError] = useState(null);
  // Bumped by the retry button. Re-running the date effect needs a dependency
  // that actually changes; setting viewDate to the value already held is a
  // no-op React bails out of, so the retry would do nothing.
  const [dateRetry, setDateRetry] = useState(0);
  const [, setTick] = useState(0);
  const initialMountRef = useRef(true);
  // The current values, for code that runs later (timers, connection events)
  // and must not act on what was true when it was set up.
  const viewDateRef = useRef(viewDate);
  const confirmedIdsRef = useRef({});

  // The student's own star ratings, id -> stars. A ref keeps
  // loadMenuAndOptimize stable (no dependency on the ratings themselves).
  const { ratingsById: contextRatings, aggregates: ratingAggregates } = useRatings();
  // Loud pilot: "Foods you like" from setup nudge the plan the way a liked dish does, and a student who skipped their
  // details plans on the starter target until they add them.
  const likesRef = useRef([]);
  const [isStarter, setIsStarter] = useState(false);
  const planRatings = (menuData) => (loudOn()
    ? withLikes(ratingsByIdRef.current, likedIdsFrom(menuData, likesRef.current))
    : ratingsByIdRef.current);
  const { friends } = useFriends();
  const ratingsByIdRef = useRef(contextRatings);
  useEffect(() => { ratingsByIdRef.current = contextRatings; }, [contextRatings]);

  // Post-confirmation rating sheet
  const [pendingRating, setPendingRating] = useState(null); // { meal, items }
  const pendingStreakRef = useRef(null); // { isViewingToday, updatedConfirmed } — deferred until sheet closes

  const loadMenuAndOptimize = useCallback(async (forceRefresh = false) => {
    setLoading(true);

    // Fetch profile first to get university routing (fast Supabase read)
    const profileData = await getUserProfile();
    if (loudOn()) {
      likesRef.current = profileData?.likedFoods ?? [];
      setIsStarter(!!profileData && !profileData.weight);
    }
    const uni = profileData?.university ?? 'brandeis';
    if (uni !== universityRef.current) {
      // University changed — reset location selection and any in-progress manual plate
      locationDefaultApplied.current = false;
      const firstLoc = Object.keys(getSelectableLocations(getUniversityConfig(uni)))[0];
      setSelectedLocation({ breakfast: firstLoc, lunch: firstLoc, dinner: firstLoc });
      setCustomMeals({ breakfast: null, lunch: null, dinner: null });
    }
    universityRef.current = uni;
    setUniversity(uni);
    // A school that is listed but not live (its menu is paused) gets a notice, never a request.
    const uniDef = UNIVERSITIES.find((u) => u.id === uni);
    if (uniDef && uniDef.available === false) {
      setPausedSchool(uniDef.name);
      setLoading(false);
      return;
    }
    setPausedSchool(null);
    const uniConfig = getUniversityConfig(uni);

    // Check menu cache
    let cachedMenuData = null;
    let cacheState = null;
    if (!forceRefresh) {
      cachedMenuData = getCachedMenu(uni);
      if (cachedMenuData) {
        const age = getCachedMenuAge(uni);
        cacheState = (age !== null && age > 60 * 60 * 1000) ? 'cache' : null;
      }
    }

    const offlineFallback = {
      date: localDateStr(),
      locations: Object.fromEntries(
        Object.entries(getSelectableLocations(uniConfig)).map(([id, loc]) => [
          id, { id, name: loc.name, shortName: loc.shortName, meals: { breakfast: [], lunch: [], dinner: [] }, isOpen: false },
        ])
      ),
    };

    // Build the menu promise — resolves to { data, offline }
    const menuPromise = cachedMenuData
      ? Promise.resolve({ data: cachedMenuData, offline: false })
      : fetchDiningMenu(uniConfig)
          .then(data => { setCachedMenu(data, uni); return { data, offline: false }; })
          .catch(() => ({ data: offlineFallback, offline: true }));

    try {
      // Menu fetch and all user-data queries run simultaneously
      const [{ data: menuData, offline }, targets, fetchedRestrictions, recentItems] = await Promise.all([
        menuPromise,
        getNutritionTargets(),
        getDietaryRestrictions(),
        getRecentItemIds(),
      ]);

      if (!offline) {
        const anyOpen = Object.values(menuData.locations ?? {}).some(loc => loc.isOpen);
        recordDiningAvailability(anyOpen, uni).catch(() => {});
      }

      setMenu(menuData);
      setUsingCachedData(offline ? 'offline' : cacheState);
      setItemAlternatives({});
      setRecommendations({ breakfast: null, lunch: null, dinner: null });
      setRestrictions(fetchedRestrictions);

      // Never plan against restrictions that could not be read: an unreadable
      // allergen list is not an empty one.
      setPlanBlocked(!!fetchedRestrictions.__unknown);
      if (targets && !fetchedRestrictions.__unknown) {
        const optimized = planDay(menuData, targets, fetchedRestrictions, recentItems, localDateStr());
        setMealPlan(optimized);
        // The database may have answered before the menu arrived, when there was no hall to point at yet.
        if (eatenRef.current.date === localDateStr()) rememberEaten(localDateStr(), eatenRef.current.plates);
      }
    } finally {
      setLoading(false);
    }
  }, [planDay, rememberEaten]);

  useEffect(() => {
    loadMenuAndOptimize();
    getStreak().then(s => setStreak(s));
  }, [loadMenuAndOptimize]);

  // Today's confirmed meals come from the database, not from this phone.
  //
  // They used to be restored only from local storage, so the screen showed
  // whatever the phone remembered, true or not. The database is what Pulse
  // counts, so it is the source of truth: on opening, on returning to the app
  // and on changing day, ask it which meals are confirmed and show that. The
  // local copy stays as a fast first paint. A failed read changes nothing.
  const savingRef = useRef(confirmingMeals);
  useEffect(() => { savingRef.current = confirmingMeals; });
  useEffect(() => {
    if (viewDate !== localDateStr()) return;
    let cancelled = false;
    const sync = async () => {
      const server = await fetchConfirmedMeals(viewDate);
      // A confirmation in flight would be wiped by a read that started before
      // it landed.
      if (cancelled || !server || Object.values(savingRef.current).some(Boolean)) return;
      const bools = { breakfast: false, lunch: false, dinner: false };
      const ids   = { breakfast: null, lunch: null, dinner: null };
      // A meal confirmed with no signal is not in the database yet, and must
      // not be shown as unconfirmed just because the database has not seen it.
      const waiting = pendingMealsFor(viewDate);
      for (const m of ['breakfast', 'lunch', 'dinner']) {
        if (server[m]) { bools[m] = true; ids[m] = server[m].rowId; }
        else if (waiting[m]) bools[m] = true;
      }
      setConfirmedMeals(bools);
      setConfirmedMealIds(ids);
      rememberEaten(viewDate, confirmedPlates(viewDate, server, readQueue()));
      try {
        localStorage.setItem('bento_confirmed_meals_v2', JSON.stringify({ date: viewDate, meals: bools }));
      } catch { /* localStorage unavailable */ }
    };
    sync();
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); };
  }, [viewDate, rememberEaten]);

  // The quest lines at the top of Today: ask on opening, on returning to the app, every couple of minutes while it is open,
  // and when a meal is confirmed, because that may have been the mystery dish.
  useEffect(() => {
    loadHints();
    const onVisible = () => { if (document.visibilityState === 'visible') loadHints(); };
    document.addEventListener('visibilitychange', onVisible);
    const t = setInterval(loadHints, 120000);
    return () => { document.removeEventListener('visibilitychange', onVisible); clearInterval(t); };
  }, []);
  useEffect(() => { loadHints(); }, [confirmedMeals]);

  // Loud pilot: a meal picked in "Log a meal" with "I ate something else" is logged as soon as its new dishes are set.
  useEffect(() => {
    const meal = logAfterBrowse.current;
    if (!meal || !customMeals[meal]?.items?.length || confirmedMeals[meal]) return;
    logAfterBrowse.current = null;
    handleConfirmMeal(meal);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customMeals]);

  // Plan the meals still to come around the ones already decided. A plate built by hand, or a meal confirmed, takes its share of
  // the day, and the others are planned for what is left: a big hand-built lunch gives a lighter dinner, a small one a bigger
  // dinner. Meals that are decided are left exactly as they are. It only runs for today and days ahead, and only when something
  // it depends on has changed, so it never loops on its own result.
  useEffect(() => {
    const inputs = planInputs.current;
    if (!mealPlan || !inputs || !menu || inputs.restrictions?.__unknown) return;
    if (viewDate < localDateStr()) return;
    const fixed = {};
    for (const m of activeMeals(shares)) {
      const loc = selectedLocation[m];
      if (customMeals[m]) fixed[m] = customMeals[m].totals;
      else if (confirmedMeals[m] && mealPlan[loc]?.[m]) fixed[m] = mealPlan[loc][m].totals;
    }
    const r = (t) => ['calories', 'protein', 'carbs', 'fat'].map((f) => Math.round(t?.[f] ?? 0));
    const daily = dailyTargetsFor(inputs.targets, viewDate);
    const sig = JSON.stringify([viewDate, shares, Object.fromEntries(Object.entries(fixed).map(([m, t]) => [m, r(t)])),
      r({ calories: daily.calories, ...daily.macros }), snackTotals.map(r), athleteOn]);
    // A plan the student has only tweaked (a serving, say) keeps their change: only a new plan or a changed decision replans.
    if (!freshPlans.current.has(mealPlan) && replanApplied.current.sig === sig) return;
    const next = replanMeals({
      menu: inputs.menu, daily, shares, fixed, snacks: snackTotals, restrictions: inputs.restrictions,
      recentIds: inputs.recent, ratingsById: planRatings(inputs.menu), prevPlan: mealPlan, options: { fuel: athleteOn },
    });
    replanApplied.current = { sig };
    setMealPlan(next);
    setRecommendations({ breakfast: null, lunch: null, dinner: null });
  // athlete and load are read through dailyTargetsFor, so they are listed here to replan when they change.
  }, [mealPlan, menu, viewDate, shares, customMeals, confirmedMeals, selectedLocation, snackTotals, athlete, athleteOn, load]);

  // Keep the home-screen widget showing today's plate. Only today: the widget
  // has no use for another day, and a student browsing tomorrow must not
  // overwrite it. A streak only counts as running if a meal was confirmed today
  // or yesterday, the same rule as the Insights tab.
  useEffect(() => {
    const today = localDateStr();
    if (viewDate !== today || !mealPlan || !menu) return;
    const yesterday = localDateStr(new Date(Date.now() - 86400000));
    const running = streak.lastConfirmedDate === today || streak.lastConfirmedDate === yesterday;
    const meals = {};
    for (const m of activeMeals(shares)) {                 // a meal Bento is not planning is left off the widget
      const loc = selectedLocation[m];
      const items = customMeals[m]?.items ?? mealPlan[loc]?.[m]?.items ?? [];
      meals[m] = { hall: menu.locations?.[loc]?.shortName ?? null, items, confirmed: !!confirmedMeals[m] };
    }
    syncWidget(buildPlatePayload({ date: today, streak: running ? streak.currentStreak : 0, meals }));
    syncWidgetMascot(outfit, mascotColor);
  }, [viewDate, mealPlan, menu, selectedLocation, customMeals, confirmedMeals, streak, outfit, mascotColor, shares]);

  useEffect(() => { viewDateRef.current = viewDate; });
  useEffect(() => { confirmedIdsRef.current = confirmedMealIds; });

  // Send meals that were confirmed with no signal. Tried on opening, on
  // returning to the app, when the connection comes back, and every 30 seconds
  // while anything is waiting, since "online" is not fired on every kind of
  // recovery. Each saved meal then counts toward the streak, which waited for it.
  useEffect(() => {
    let stopped = false;
    const run = async () => {
      if (readQueue().length === 0) return;
      let result;
      try { result = await flushPendingConfirms(); } catch { return; }
      if (stopped) return;
      setPendingMeals(pendingMealsFor(viewDateRef.current));
      if (!result.synced.length) return;
      const today = localDateStr();
      setConfirmedMealIds((prev) => {
        const next = { ...prev };
        for (const m of result.synced) if (m.date === viewDateRef.current) next[m.meal] = m.rowId;
        return next;
      });
      for (const m of result.synced) {
        const streakResult = m.date === today ? await incrementStreak() : await incrementStreakForDate(m.date);
        if (streakResult && !stopped) {
          setStreak({ currentStreak: streakResult.currentStreak, longestStreak: streakResult.longestStreak, lastConfirmedDate: m.date });
        }
      }
    };
    run();
    const onVisible = () => { if (document.visibilityState === 'visible') run(); };
    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(run, 30000);
    return () => {
      stopped = true;
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, []);

  // Date navigation: when viewDate changes (not on initial mount — that's handled above).
  useEffect(() => {
    if (initialMountRef.current) {
      initialMountRef.current = false;
      return;
    }
    const today    = localDateStr();

    const savedPlan = readPlanCache()[viewDate] || { breakfast: null, lunch: null, dinner: null };

    setMealPlan(null);
    // Cleared until the database answers, except for meals waiting in the queue:
    // the database has not seen those, so it cannot restore them, and with no
    // signal it would not answer at all.
    const waiting = pendingMealsFor(viewDate);
    setConfirmedMeals({ breakfast: waiting.breakfast, lunch: waiting.lunch, dinner: waiting.dinner });
    setConfirmedMealIds({ breakfast: null, lunch: null, dinner: null });
    setPendingMeals(waiting);
    setCustomMeals(savedPlan);
    setItemAlternatives({});
    setRecommendations({ breakfast: null, lunch: null, dinner: null });
    locationDefaultApplied.current = false;

    if (viewDate === today) {
      loadMenuAndOptimize();
      return;
    }

    // Past or future date — debounce so rapid ← → clicks don't each fire a fetch
    setDateLoading(true);
    setDateError(null);
    const capturedDate = viewDate;
    const timer = setTimeout(async () => {
      try {
        const [menuData, confirmedForDate, targets, fetchedRestrictions, recentItems] = await Promise.all([
          fetchDiningMenu(getUniversityConfig(universityRef.current), capturedDate),
          getConfirmedMealsForDate(capturedDate),
          getNutritionTargets(),
          getDietaryRestrictions(),
          getRecentItemIds(),
        ]);
        setMenu(menuData);

        const confirmedBool = { breakfast: false, lunch: false, dinner: false };
        const confirmedIds  = { breakfast: null,  lunch: null,  dinner: null  };
        for (const meal of ['breakfast', 'lunch', 'dinner']) {
          const record = confirmedForDate[meal];
          if (record) { confirmedBool[meal] = true; confirmedIds[meal] = record.rowId; }
        }
        const waiting = pendingMealsFor(capturedDate);
        for (const meal of ['breakfast', 'lunch', 'dinner']) {
          if (!confirmedBool[meal] && waiting[meal]) confirmedBool[meal] = true;
        }
        setConfirmedMeals(confirmedBool);
        setConfirmedMealIds(confirmedIds);
        setPendingMeals(waiting);
        setRestrictions(fetchedRestrictions);
        // Set before the plan is built, so planDay puts the eaten plates in.
        eatenRef.current = { date: capturedDate, plates: confirmedPlates(capturedDate, confirmedForDate, readQueue()) };

        if (fetchedRestrictions.__unknown) {
          setDateError({ date: capturedDate, kind: 'fetch' });
        } else if (targets) {
          const optimized = planDay(menuData, targets, fetchedRestrictions, recentItems, capturedDate);
          setMealPlan(optimized);
          rememberEaten(capturedDate, eatenRef.current.plates);
        } else {
          // Menu loaded, but there is nothing to build a plate against. Second
          // route to the same blank screen, and worth saying out loud rather
          // than showing a network error for a setup problem.
          setDateError({ date: capturedDate, kind: 'setup' });
        }
      } catch {
        // A failure here used to be swallowed in silence. mealPlan stayed null,
        // and the only error banner in this component is gated on "is this
        // today", so tomorrow rendered as a header, a date, and nothing else,
        // with no message and no way to retry. Record the failure against the
        // date requested so the banner shows on whichever day actually failed.
        setDateError({ date: capturedDate, kind: 'fetch' });
      } finally {
        setDateLoading(false);
      }
    }, 300);
    return () => { clearTimeout(timer); setDateLoading(false); };
  }, [viewDate, dateRetry, loadMenuAndOptimize]); // eslint-disable-line react-hooks/exhaustive-deps

  // Retroactive streak check: if today's menu loads and a meal is already
  // confirmed (in a prior session, or before this rule changed), fire the streak
  // now. Only runs for today. Past dates are handled in handleConfirmMeal.
  useEffect(() => {
    if (!menu || viewDate !== localDateStr()) return;
    if (!['breakfast', 'lunch', 'dinner'].some(m => confirmedMeals[m])) return;
    incrementStreak().then(result => {
      if (!result) return;
      setStreak({ currentStreak: result.currentStreak, longestStreak: result.longestStreak, lastConfirmedDate: localDateStr() });
      const badge = getNewBadge(result.prevLongest, result.longestStreak);
      setPendingBadge(badge);
      setShowStreakCelebration(true);
    });
  }, [menu]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-render every minute so hasMealPassed() stays current while the page is open
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 60000);
    return () => clearInterval(id);
  }, []);

  // On first load, auto-select the location that actually has items for each
  // meal. Kosher students are no longer steered to a separate location — the
  // kosher table is part of Sherman now, and their restriction filters the
  // plate, so they can take from either table in the same hall.
  useEffect(() => {
    if (!mealPlan || !restrictions || locationDefaultApplied.current) return;
    locationDefaultApplied.current = true;

    setSelectedLocation(prev => {
      const next = { ...prev };
      for (const meal of ['breakfast', 'lunch', 'dinner']) {
        const currentItems = mealPlan[prev[meal]]?.[meal]?.items ?? [];
        if (currentItems.length === 0) {
          const bestLoc = Object.keys(mealPlan ?? {}).find(
            loc => (mealPlan[loc]?.[meal]?.items ?? []).length > 0
          );
          if (bestLoc) next[meal] = bestLoc;
        }
      }
      return next;
    });
  }, [mealPlan, restrictions]);

  // Re-optimize or reload when settings change
  useEffect(() => {
    if (settingsVersion === 0) return;
    let cancelled = false;
    async function handleSettingsChange() {
      const profileData = await getUserProfile();
      if (cancelled) return;
      const newUni = profileData?.university ?? 'brandeis';
      if (newUni !== universityRef.current) {
        // University changed — full menu reload for the new school
        loadMenuAndOptimize(true);
        return;
      }
      // Same university — re-optimize with updated preferences (no refetch needed)
      if (!menu) return;
      const [targets, fetchedRestrictions, recentItems] = await Promise.all([
        getNutritionTargets(),
        getDietaryRestrictions(),
        getRecentItemIds(),
      ]);
      if (cancelled) return;
      setRestrictions(fetchedRestrictions);
      // Changing the kosher restriction no longer moves you to another
      // location; it just changes what the optimizer puts on the plate. Only
      // drop a selection that points at a location which no longer exists.
      const locIds = Object.keys(getSelectableLocations(getUniversityConfig(universityRef.current)));
      setSelectedLocation(prev => {
        if (Object.values(prev).every(l => locIds.includes(l))) return prev;
        return Object.fromEntries(
          Object.entries(prev).map(([meal, loc]) => [meal, locIds.includes(loc) ? loc : locIds[0]])
        );
      });
      if (targets && !fetchedRestrictions.__unknown) {
        if (cancelled) return;
        const optimized = planDay(menu, targets, fetchedRestrictions, recentItems, viewDateRef.current);
        setMealPlan(optimized);
        setItemAlternatives({});
        setRecommendations({ breakfast: null, lunch: null, dinner: null });
      }
    }
    handleSettingsChange();
    return () => { cancelled = true; };
  }, [settingsVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const navigateDate = (delta) => {
    setViewDate(prev => {
      const tomorrow = localDateStr(new Date(Date.now() + 86400000));
      const d = new Date(prev + 'T12:00:00');
      d.setDate(d.getDate() + delta);
      const next = localDateStr(d);
      return next > tomorrow ? prev : next;
    });
  };

  const handleLocationChange = (meal, location) => {
    setSelectedLocation((prev) => ({ ...prev, [meal]: location }));
    setRecommendations((prev) => ({ ...prev, [meal]: null }));
  };

  const handleLoadRecommendations = async (meal) => {
    if (recommendations[meal] !== null) return;
    const location = selectedLocation[meal];
    const currentMealPlan = mealPlan[location][meal];
    const [restrictions, recentItems] = await Promise.all([
      getDietaryRestrictions(),
      getRecentItemIds(),
    ]);
    // Suggest nothing rather than suggest against restrictions that were not read.
    if (restrictions.__unknown) {
      setRecommendations((prev) => ({ ...prev, [meal]: [] }));
      return;
    }
    const excludeIds = new Set(currentMealPlan.items.map((i) => i.id));
    const recs = findRecommendedAdditions(
      menu.locations[location].meals[meal],
      currentMealPlan.target,
      currentMealPlan.totals,
      restrictions,
      recentItems,
      excludeIds,
      meal,
      currentMealPlan.items,
      3,
      planRatings(menu)
    );
    setRecommendations((prev) => ({ ...prev, [meal]: recs }));
  };

  const handleAddItem = (meal, item) => {
    const location = selectedLocation[meal];
    const currentItems = mealPlan?.[location]?.[meal]?.items ?? [];
    if (currentItems.some((i) => i.id === item.id)) return;
    const newItems = [...currentItems, { ...item, userAdded: true }];
    const newTotals = sumItems(newItems);
    setMealPlan((prev) => {
      const newPlan = {
        ...prev,
        [location]: {
          ...prev[location],
          [meal]: { ...prev[location][meal], items: newItems, totals: newTotals },
        },
      };
      const dailyTotals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
      ['breakfast', 'lunch', 'dinner'].forEach((m) => {
        const loc = m === meal ? location : selectedLocation[m];
        if (newPlan[loc]?.[m]) {
          dailyTotals.calories += newPlan[loc][m].totals.calories;
          dailyTotals.protein  += newPlan[loc][m].totals.protein;
          dailyTotals.carbs    += newPlan[loc][m].totals.carbs;
          dailyTotals.fat      += newPlan[loc][m].totals.fat;
        }
      });
      newPlan.dailyTotals = { ...prev.dailyTotals, [location]: dailyTotals };
      return newPlan;
    });
    setCustomMeals(prev => {
      const next = { ...prev, [meal]: { items: newItems, totals: newTotals } };
      writePlanCache(viewDate, next);
      return next;
    });
    setRecommendations((prev) => ({ ...prev, [meal]: null }));
  };

  // How many servings of one item a student took. Works on both plate kinds:
  // a Bento-built plate lives in mealPlan[location][meal], a hand-built one in
  // customMeals[meal], and each keeps its own totals.
  const handleServingsChange = (meal, itemId, next) => {
    const clamped = Math.max(1, Math.min(MAX_SERVINGS, next));

    if (customMeals[meal]) {
      setCustomMeals((prev) => {
        const plan = prev[meal];
        if (!plan) return prev;
        const items = plan.items.map((i) => (i.id === itemId ? { ...i, servings: clamped } : i));
        const updated = { ...prev, [meal]: { items, totals: sumItems(items) } };
        writePlanCache(viewDate, updated);
        return updated;
      });
      return;
    }

    const location = selectedLocation[meal];
    setMealPlan((prev) => {
      const current = prev?.[location]?.[meal];
      if (!current) return prev;
      const items = current.items.map((i) => (i.id === itemId ? { ...i, servings: clamped } : i));
      return {
        ...prev,
        [location]: { ...prev[location], [meal]: { ...current, items, totals: sumItems(items) } },
      };
    });
  };

  const handleRemoveItem = (meal, itemId) => {
    const location = selectedLocation[meal];
    const currentItems = mealPlan?.[location]?.[meal]?.items ?? [];
    if (!currentItems.some((i) => i.id === itemId)) return;
    const newItems = currentItems.filter((i) => i.id !== itemId);
    const newTotals = sumItems(newItems);
    setMealPlan((prev) => {
      const newPlan = {
        ...prev,
        [location]: {
          ...prev[location],
          [meal]: { ...prev[location][meal], items: newItems, totals: newTotals },
        },
      };
      const dailyTotals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
      ['breakfast', 'lunch', 'dinner'].forEach((m) => {
        const loc = m === meal ? location : selectedLocation[m];
        if (newPlan[loc]?.[m]) {
          dailyTotals.calories += newPlan[loc][m].totals.calories;
          dailyTotals.protein  += newPlan[loc][m].totals.protein;
          dailyTotals.carbs    += newPlan[loc][m].totals.carbs;
          dailyTotals.fat      += newPlan[loc][m].totals.fat;
        }
      });
      newPlan.dailyTotals = { ...prev.dailyTotals, [location]: dailyTotals };
      return newPlan;
    });
    setCustomMeals(prev => {
      const next = { ...prev, [meal]: { items: newItems, totals: newTotals } };
      writePlanCache(viewDate, next);
      return next;
    });
  };

  const handleLoadAlternatives = async (meal, location, itemIndex, currentItem) => {
    const key = `${location}-${meal}-${itemIndex}`;
    if (key in itemAlternatives) return;
    const currentMealPlan = mealPlan[location][meal];
    const [restrictions, recentItems] = await Promise.all([
      getDietaryRestrictions(),
      getRecentItemIds(),
    ]);
    if (restrictions.__unknown) {
      setItemAlternatives((prev) => ({ ...prev, [key]: [] }));
      return;
    }
    const excludeIds = new Set(currentMealPlan.items.map((i) => i.id));
    const alts = findAlternatives(
      currentItem,
      menu.locations[location].meals[meal],
      currentMealPlan.target,
      currentMealPlan.totals,
      restrictions,
      recentItems,
      excludeIds,
      4,
      planRatings(menu)
    );
    setItemAlternatives((prev) => ({ ...prev, [key]: alts }));
  };

  const handleSwapToItem = (meal, itemIndex, newItem) => {
    if (!mealPlan) return;
    const location = selectedLocation[meal];
    const key = `${location}-${meal}-${itemIndex}`;
    const newItems = [...(mealPlan[location][meal].items)];
    newItems[itemIndex] = newItem;
    const newTotals = sumItems(newItems);

    setMealPlan((prev) => {
      const newPlan = {
        ...prev,
        [location]: {
          ...prev[location],
          [meal]: { ...prev[location][meal], items: newItems, totals: newTotals },
        },
      };
      const dailyTotals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
      ['breakfast', 'lunch', 'dinner'].forEach((m) => {
        const loc = m === meal ? location : selectedLocation[m];
        if (newPlan[loc]?.[m]) {
          dailyTotals.calories += newPlan[loc][m].totals.calories;
          dailyTotals.protein  += newPlan[loc][m].totals.protein;
          dailyTotals.carbs    += newPlan[loc][m].totals.carbs;
          dailyTotals.fat      += newPlan[loc][m].totals.fat;
        }
      });
      newPlan.dailyTotals = { ...prev.dailyTotals, [location]: dailyTotals };
      return newPlan;
    });

    setCustomMeals(prev => {
      const next = { ...prev, [meal]: { items: newItems, totals: newTotals } };
      writePlanCache(viewDate, next);
      return next;
    });

    // Clear cached alternatives for this slot since the item changed
    setItemAlternatives((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleUndo = async (meal) => {
    const rowId = confirmedMealIds[meal];
    if (pendingMeals[meal]) {
      // Never reached the database, so there is nothing there to remove.
      removeEntry(viewDate, meal);
      setPendingMeals(prev => ({ ...prev, [meal]: false }));
    } else if (rowId) await removeMealFromHistory(rowId);
    // The eaten plate is forgotten, so the replan gives this meal a planned plate again.
    if (eatenRef.current.date === viewDate && eatenRef.current.plates[meal]) {
      const { [meal]: _gone, ...rest } = eatenRef.current.plates;
      eatenRef.current = { date: viewDate, plates: rest };
    }
    const updatedConfirmed = { ...confirmedMeals, [meal]: false };
    setConfirmedMeals(updatedConfirmed);
    setConfirmedMealIds(prev => ({ ...prev, [meal]: null }));
    if (viewDate === localDateStr()) {
      try {
        localStorage.setItem('bento_confirmed_meals_v2', JSON.stringify({ date: localDateStr(), meals: updatedConfirmed }));
      } catch { /* localStorage unavailable */ }
    }
  };

  const handleBrowserDone = (meal, selectedItems) => {
    const newPlan = selectedItems.length === 0 ? null : {
      items: selectedItems,
      totals: sumItems(selectedItems),
    };
    setCustomMeals(prev => {
      const next = { ...prev, [meal]: newPlan };
      writePlanCache(viewDate, next);
      return next;
    });
  };

  // A day counts once the student confirms ANY meal.
  //
  // This used to require every meal the dining halls served that day, which in
  // practice meant all three. The data says that is the wrong bar: of 33 active
  // user-days, 55% had one meal confirmed, 15% had two, and only 30% had three.
  // So seven days in ten silently earned nothing, consecutive runs almost never
  // formed, and every streak row in production was stuck at 1.
  //
  // Calling this on every confirm is safe. increment_streak returns an empty set
  // when the date is already the last confirmed one, so the first meal of the day
  // advances the streak and the rest are no-ops.
  const runStreakCheck = async (isViewingToday, updatedConfirmed) => {
    const anyConfirmed = ['breakfast', 'lunch', 'dinner'].some(m => updatedConfirmed[m]);
    if (anyConfirmed) {
      const streakFn = isViewingToday ? incrementStreak : () => incrementStreakForDate(viewDate);
      const result = await streakFn();
      if (result) {
        setStreak({ currentStreak: result.currentStreak, longestStreak: result.longestStreak, lastConfirmedDate: viewDate });
        const badge = getNewBadge(result.prevLongest, result.longestStreak);
        setPendingBadge(badge);
        setShowStreakCelebration(true);
      }
    }
  };

  const handleConfirmMeal = async (meal) => {
    if (confirmingMeals[meal] || confirmedMeals[meal]) return;
    // Nobody has eaten tomorrow's meal yet. The button is gone on future days, and this keeps any other path honest.
    if (viewDate > localDateStr()) return;
    setConfirmingMeals(prev => ({ ...prev, [meal]: true }));
    const location = selectedLocation[meal];
    const mealItems = customMeals[meal]?.items ?? mealPlan[location][meal].items;
    const today = localDateStr();
    const isViewingToday = viewDate === today;
    const confirmDate = isViewingToday ? today : viewDate;
    const hall = menu?.locations?.[location]?.shortName ?? null;
    const confirmedAt = new Date().toISOString();
    setSaveError(null);
    let rowId = null;
    let queued = false;
    try {
      rowId = await withTimeout(addMealToHistory(mealItems, meal, isViewingToday ? null : viewDate, hall, confirmedAt));
    } catch (err) {
      if (!isOfflineError(err)) {
        // The database refused it. Not saved, so not confirmed: no confetti, no
        // streak, nothing stored locally. The screen must never claim what the
        // database does not have.
        setConfirmingMeals(prev => ({ ...prev, [meal]: false }));
        setSaveError({ meal, code: err.code ?? 'error', message: err.message ?? 'Unknown error' });
        haptics.warning();
        return;
      }
      // No signal. Keep the meal on the phone and send it when there is some.
      // It is shown as confirmed, with a note that it has not been sent, and the
      // streak waits until it has been.
      let userId = null;
      try { userId = (await getSession())?.user?.id ?? null; } catch { /* tagged on send */ }
      enqueue({ userId, date: confirmDate, meal, items: mealItems, hall, confirmedAt });
      queued = true;
    }
    setConfirmingMeals(prev => ({ ...prev, [meal]: false }));
    // What was just eaten stays on the card through the next reload, even before the database is asked again.
    if (eatenRef.current.date === confirmDate) {
      eatenRef.current = { date: confirmDate, plates: { ...eatenRef.current.plates, [meal]: { items: mealItems, hall } } };
    } else {
      eatenRef.current = { date: confirmDate, plates: { [meal]: { items: mealItems, hall } } };
    }
    const updatedConfirmed = { ...confirmedMeals, [meal]: true };
    setConfirmedMeals(updatedConfirmed);
    setConfirmedMealIds(prev => ({ ...prev, [meal]: rowId }));
    if (queued) setPendingMeals(prev => ({ ...prev, [meal]: true }));
    if (isViewingToday) {
      try {
        localStorage.setItem('bento_confirmed_meals_v2', JSON.stringify({ date: today, meals: updatedConfirmed }));
      } catch { /* localStorage unavailable */ }
    }
    // Show rating sheet; defer streak check until it closes. A queued meal has
    // no streak check here: it runs once the meal has actually been saved.
    pendingStreakRef.current = queued ? null : { isViewingToday, updatedConfirmed };
    setShowConfetti(true);
    haptics.success();
    setPendingRating({ meal, items: mealItems, locationId: location, date: confirmDate, queued });
  };

  // The sheet after a queued confirmation has no saved meal to attach its
  // answers to, so they are kept with the queued meal and sent with it. If the
  // meal was sent while the sheet was open, they are sent straight away.
  const handleDeferExtras = (info, { ratings, consumed }) => {
    if (attachExtras(info.date, info.meal, { ratings, consumed })) return;
    const rowId = confirmedIdsRef.current[info.meal];
    if (rowId) setMealConsumption(rowId, consumed).catch(() => {});
  };

  const handleRatingClose = () => {
    const info = pendingStreakRef.current;
    pendingStreakRef.current = null;
    setPendingRating(null);
    if (info) runStreakCheck(info.isViewingToday, info.updatedConfirmed);
  };

  const handleStreakCelebrationDismiss = () => {
    setShowStreakCelebration(false);
    if (pendingBadge) {
      setNewBadge(pendingBadge);
      setPendingBadge(null);
    }
  };

  const calculateSelectedDayTotals = () => {
    if (!mealPlan) return { calories: 0, protein: 0, carbs: 0, fat: 0 };

    let totals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
    activeMeals(shares).forEach((meal) => {
      const custom = customMeals[meal];
      if (custom) {
        totals.calories += custom.totals.calories;
        totals.protein  += custom.totals.protein;
        totals.carbs    += custom.totals.carbs;
        totals.fat      += custom.totals.fat;
      } else {
        const location = selectedLocation[meal];
        if (mealPlan[location] && mealPlan[location][meal]) {
          totals.calories += mealPlan[location][meal].totals.calories;
          totals.protein  += mealPlan[location][meal].totals.protein;
          totals.carbs    += mealPlan[location][meal].totals.carbs;
          totals.fat      += mealPlan[location][meal].totals.fat;
        }
      }
    });
    for (const t of snackTotals) {
      totals.calories += t.calories;
      totals.protein  += t.protein;
      totals.carbs    += t.carbs;
      totals.fat      += t.fat;
    }
    return totals;
  };

  if (loading) {
    return (
      // A skeleton in the shape of Today: date row, Bento's line, the hero, four stat tiles, two meal cards. The page
      // keeps its layout while the menu loads, and nothing jumps when it arrives.
      <div className="meal-plan-skeleton" role="status" aria-live="polite">
        <span className="sr-only">Loading today's menu</span>
        <div className="sk sk-date" />
        <div className="sk-row"><div className="sk sk-av" /><div className="sk sk-say" /></div>
        <div className="sk sk-hero" />
        <div className="sk-stats">{[0, 1, 2, 3].map((i) => <div key={i} className="sk sk-stat" />)}</div>
        <div className="sk sk-card" />
        <div className="sk sk-card" />
      </div>
    );
  }

  if (pausedSchool) {
    return (
      <div className="meal-plan-error">
        <p>Bento is not live at {pausedSchool} yet. Menus are coming soon. You can switch schools in Settings.</p>
      </div>
    );
  }

  const todayStr    = localDateStr();
  const tomorrowStr = localDateStr(new Date(Date.now() + 86400000));
  const isViewingToday     = viewDate === todayStr;
  const isViewingTomorrow  = viewDate === tomorrowStr;
  const isViewingPast      = viewDate < todayStr;

  if (!mealPlan && !dateLoading && isViewingToday) {
    return (
      <div className="meal-plan-error">
        {planBlocked || usingCachedData === 'offline'
          ? <p>Bento could not reach its servers, so today's plate is not built yet. Check your connection and reopen the app.</p>
          : <p>Unable to generate meal plan. Please complete setup first.</p>}
      </div>
    );
  }

  const dayTotals = mealPlan ? calculateSelectedDayTotals() : { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const targets   = mealPlan?.targets;

  const viewDateFormatted = new Date(viewDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  const getMealPast = (meal) => {
    if (isViewingPast)    return true;
    if (isViewingTomorrow) return false;
    return hoursHavePassed(mealHoursFor(menu, selectedLocation[meal], meal));
  };

  // A snack between meals, picked from the menu of `meal` at the hall chosen for it.
  const renderSnack = (slot, meal) => {
    const loc = selectedLocation[meal];
    return (
      <SnackSlot
        date={viewDate}
        slot={slot}
        snack={daySnacks[slot]}
        menuItems={menu?.locations?.[loc]?.meals?.[meal] ?? []}
        hallLabel={menu?.locations?.[loc]?.shortName ?? null}
        restrictions={restrictions}
        canEdit={!isViewingPast}
      />
    );
  };

  const loudToday = loud && isViewingToday && !dateLoading && !!mealPlan;
  // Any other day in the pilot: the same date bar and rings, over the full list of meals.
  const loudDay = loud && !isViewingToday && !dateLoading && !!mealPlan;
  const loudData = loudToday || loudDay;
  const dateNav = {
    word: isViewingToday ? 'Today' : isViewingTomorrow ? 'Tomorrow'
      : viewDate === localDateStr(new Date(Date.now() - 86400000)) ? 'Yesterday'
      : new Date(viewDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long' }),
    date: new Date(viewDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
    onPrev: () => { haptics.selection(); navigateDate(-1); },
    onNext: () => { haptics.selection(); navigateDate(1); },
    nextDisabled: isViewingTomorrow,
  };
  const dietLabel = (() => {
    if (!restrictions) return null;
    const parts = [
      restrictions.vegan ? 'Vegan' : restrictions.vegetarian ? 'Vegetarian' : null,
      restrictions.glutenFree ? 'Gluten-free' : null,
      restrictions.dairyFree ? 'Dairy-free' : null,
      restrictions.nutFree ? 'Nut-free' : null,
      restrictions.halal ? 'Halal' : null,
      restrictions.kosher ? 'Kosher' : null,
      restrictions.allergies?.length ? 'Allergy-safe' : null,
    ].filter(Boolean);
    return parts.length ? parts.slice(0, 2).join(' · ') : null;
  })();
  const loudMeals = loudData ? ['breakfast', 'lunch', 'dinner'].map((meal) => {
    const loc = selectedLocation[meal];
    const items = customMeals[meal]?.items ?? mealPlan[loc]?.[meal]?.items ?? [];
    return {
      meal,
      active: activeMeals(shares).includes(meal) && !(meal === 'dinner' && dinnerOut),
      confirmed: !!confirmedMeals[meal],
      hours: mealHoursFor(menu, loc, meal),
      hall: menu?.locations?.[loc]?.shortName ?? 'the dining hall',
      items: items.map((item) => {
        // How many servings, and what one serving is: "2 servings · 1 cup each".
        const n = servingsOf(item);
        const raw = formatServing(item.serving, 1);
        // "1 serving" or "1 each" says nothing about size, so only the count shows.
        const one = raw && !/^1 (serving|each|ea)s?$/i.test(raw.trim()) ? raw : null;
        const portion = n > 1 ? `${n} servings${one ? ` · ${one} each` : ''}` : `1 serving${one ? ` · ${one}` : ''}`;
        return { id: item.id, name: item.name, portion, avg: ratingAggregates?.[item.id]?.avg ?? null };
      }),
    };
  }) : [];
  // The rings count what was eaten, not what is planned: only confirmed meals.
  const eatenTotals = loudData ? activeMeals(shares).filter((meal) => confirmedMeals[meal]).reduce((t, meal) => {
    const m = customMeals[meal]?.totals ?? mealPlan[selectedLocation[meal]]?.[meal]?.totals;
    return m ? { calories: t.calories + (m.calories ?? 0), protein: t.protein + (m.protein ?? 0) } : t;
  }, { calories: 0, protein: 0 }) : null;
  const loudTargets = loudData && targets ? (() => {
    const t = dayTargetsFor(targets, shares);
    return { calories: t.calories, protein: t.macros?.protein ?? 0 };
  })() : null;
  const friendsOut = loudToday ? hereNow(friends ?? []).map((f) => ({ name: f.display_name ?? 'A buddy', where: presenceLine(f), color: f.mascot_color ?? null })) : [];

  return (
    <div className={`meal-plan${loud ? ' loud loud-page' : ''}`}>
      {loudToday && (
        <LoudToday
          dateNav={dateNav}
          streak={streak.currentStreak}
          dietLabel={dietLabel}
          meals={loudMeals}
          totals={eatenTotals}
          targets={loudTargets}
          bentoSay={isViewingToday ? (questSays(questHints) ?? bentoSays({ hour: new Date().getHours(), today: localDateStr(), confirmed: confirmedMeals, streak })) : null}
          outfit={displayOutfit}
          onCloset={() => setShowCloset(true)}
          starter={isStarter}
          onPersonalize={onPersonalize}
          friendsOut={friendsOut}
          confirming={confirmingMeals}
          onConfirm={handleConfirmMeal}
          onChangeDishes={(meal, opts) => { logAfterBrowse.current = opts?.thenLog ? meal : null; setLoudBrowse(meal); }}
          onFriends={onOpenBuddies}
        />
      )}
      {loud && !loudToday && (
        <LoudDay
          dateNav={dateNav}
          ready={loudDay}
          past={isViewingPast}
          meals={loudMeals}
          eaten={eatenTotals}
          planned={{ calories: dayTotals.calories, protein: dayTotals.protein }}
          targets={loudTargets}
        />
      )}
      {loudToday && loudBrowse && (
        <MenuBrowser
          key={`loud-${loudBrowse}-${selectedLocation[loudBrowse]}`}
          meal={loudBrowse}
          locationLabel={menu?.locations?.[selectedLocation[loudBrowse]]?.shortName}
          items={menu?.locations?.[selectedLocation[loudBrowse]]?.meals?.[loudBrowse] ?? []}
          restrictions={restrictions}
          initialSelected={customMeals[loudBrowse]?.items ?? mealPlan[selectedLocation[loudBrowse]]?.[loudBrowse]?.items}
          onDone={(items) => { handleBrowserDone(loudBrowse, items); setLoudBrowse(null); }}
          onClose={() => { logAfterBrowse.current = null; setLoudBrowse(null); }}
          className="open"
        />
      )}
      {loudToday && (
        <button type="button" className={`loud-more${loudMore ? ' is-open' : ''}`} onClick={() => setLoudMore((v) => !v)} style={{ margin: '0 16px', width: 'calc(100% - 32px)' }}>
          {loudMore ? 'Hide the full day' : 'See the full day: every meal, halls, servings'}
        </button>
      )}
      {!loud && (
      <header className="meal-plan-header">
        <div className="header-top">
          <BentoLogo className="header-logo-sm" />
        </div>
        <div className="date-nav">
          <button className="date-nav-btn" onClick={() => navigateDate(-1)} aria-label="Previous day">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <p className="date">{viewDateFormatted}</p>
          <button className="date-nav-btn" onClick={() => navigateDate(1)} disabled={isViewingTomorrow} aria-label="Next day">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>
      </header>
      )}

      {isViewingToday && usingCachedData === 'cache' && (
        <div className="cache-warning">
          Showing saved menu · <button onClick={() => loadMenuAndOptimize(true)}>Refresh</button>
        </div>
      )}
      {isViewingToday && usingCachedData === 'offline' && (
        <div className="cache-warning cache-warning-error">
          Couldn't reach dining servers · <button onClick={() => loadMenuAndOptimize(true)}>Retry</button>
        </div>
      )}
      {/* Same failure, on a day other than today. Without this the screen is
          blank and gives no reason and no way out. */}
      {!isViewingToday && dateError?.date === viewDate && !dateLoading && (
        dateError.kind === 'setup' ? (
          <div className="cache-warning">
            Set your nutrition targets to see a plate for this day.
          </div>
        ) : (
          <div className="cache-warning cache-warning-error">
            Couldn't load this day's menu · <button onClick={() => setDateRetry(n => n + 1)}>Retry</button>
          </div>
        )
      )}

      {dateLoading && (
        <div className="date-loading">
          <div className="spinner spinner-sm"></div>
        </div>
      )}

      {!loud && boxOn && !dateLoading && mealPlan && targets && (() => {
        const on = activeMeals(shares);
        const boxMeals = ['breakfast', 'lunch', 'dinner'].map((id) => ({
          id,
          active: on.includes(id),
          items: customMeals[id]?.items ?? mealPlan[selectedLocation[id]]?.[id]?.items ?? [],
          confirmed: !!confirmedMeals[id],
          note: id === 'breakfast' && skipBreakfast ? 'skipped' : id === 'dinner' && dinnerOut ? 'eating out' : undefined,
        }));
        const dayOfYear = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
        return (
          <DayBox
            meals={boxMeals}
            calories={dayTotals.calories}
            calorieTarget={dayTargetsFor(targets, shares)?.calories}
            protein={dayTotals.protein}
            seed={dayOfYear}
            onOpenMeal={(id) => document.querySelector(`.meal-card.meal-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          />
        );
      })()}
      {!loudToday && isViewingToday && !dateLoading && mealPlan && (() => {
        // A quest waiting for you (a mystery dish, a Rainbow plate color) is what Bento says, ahead of the usual line.
        const say = questSays(questHints) ?? bentoSays({
          hour: new Date().getHours(),
          today: localDateStr(),
          confirmed: confirmedMeals,
          streak,
        });
        // Keyed on the line, so the bubble pops again when the line changes.
        return (
          <div className="bento-says" key={say.text}>
            <div className="bento-says-side">
              <button className="bento-says-mascot" onClick={() => setShowCloset(true)} aria-label="Open Bento's closet">
                <Mascot mood={say.mood} size={60} outfit={displayOutfit} />
              </button>
              {/* Tapping Bento always opened the closet, with nothing to say so. The pill says it. */}
              <button className="closet-pill" onClick={() => setShowCloset(true)}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 8.2a2.4 2.4 0 1 0-2.4-2.4" />
                  <path d="M12 8.2v1.6L3.6 15.4a1.4 1.4 0 0 0 .8 2.6h15.2a1.4 1.4 0 0 0 .8-2.6L12 9.8" />
                </svg>
                Closet
              </button>
            </div>
            <div className="bento-says-bubble">{say.text}</div>
          </div>
        );
      })()}

      {athleteOn && !dateLoading && (
        <TrainingDayBanner date={viewDate} load={load} source={loadSource} isToday={isViewingToday} weekAvailable={extrasOn} />
      )}
      {!loud && !boxOn && !dateLoading && mealPlan && targets && (
        <DailySummary totals={dayTotals} targets={dayTargetsFor(targets, shares)} />
      )}

      {!dateLoading && mealPlan && (!loudToday || loudMore) && (
      <div className="meals-timeline">
        {athleteOn && <LoadPicker date={viewDate} load={load} isToday={isViewingToday} />}
        {extrasOn && !isViewingPast && <WaterRow date={viewDate} cups={cups} goal={waterGoal()} isToday={isViewingToday} />}
        {skipBreakfast && (
          <p className="meal-off-note">
            Breakfast is off, so Bento plans two larger meals.{' '}
            <button type="button" onClick={() => setSkipBreakfast(false)}>Turn it back on</button>
          </p>
        )}
        {['breakfast', 'lunch', 'dinner'].filter((meal) => meal !== 'breakfast' || !skipBreakfast).map((meal) => (
          <Fragment key={meal}>
          {/* With breakfast off, the morning gap sits before lunch and uses the lunch menu. */}
          {athleteOn && meal === 'lunch' && skipBreakfast && renderSnack('morning', 'lunch')}
          {meal === 'dinner' && dinnerOut ? (
            <div key="dinner-out" className="meal-card meal-out">
              <div>
                <h3>Dinner</h3>
                <span className="meal-out-sub">Eating out. Bento leaves it off today's plan.</span>
              </div>
              <button type="button" className="meal-chip" onClick={() => setDinnerOut(viewDate, false)}>Back to the dining hall</button>
            </div>
          ) : (
          <MealCard
            key={meal}
            meal={meal}
            mealTime={mealHoursFor(menu, selectedLocation[meal], meal)}
            isPast={getMealPast(meal)}
            isFuture={viewDate > localDateStr()}
            locationOptions={Object.values(getSelectableLocations(getUniversityConfig(university))).map(loc => ({
              id: loc.id,
              label: loc.shortName,
            }))}
            locationData={Object.fromEntries(
              Object.keys(getSelectableLocations(getUniversityConfig(university))).map(locId => [
                locId,
                {
                  plan: mealPlan[locId]?.[meal],
                  isOpen: menu?.locations?.[locId]?.isOpen ?? true,
                  rawCount: menu?.locations?.[locId]?.meals?.[meal]?.length ?? 0,
                  rawItems: menu?.locations?.[locId]?.meals?.[meal] ?? [],
                  fetchFailed: menu?.locations?.[locId]?.fetchFailed === true,
                },
              ])
            )}
            onRetryMenu={() => loadMenuAndOptimize(true)}
            customPlan={customMeals[meal]}
            onBrowserDone={(items) => handleBrowserDone(meal, items)}
            isKosherUser={restrictions?.kosher ?? false}
            restrictions={restrictions}
            selectedLocation={selectedLocation[meal]}
            onLocationChange={(loc) => handleLocationChange(meal, loc)}
            itemAlternatives={itemAlternatives}
            onLoadAlternatives={handleLoadAlternatives}
            onSwapToItem={(index, newItem) => handleSwapToItem(meal, index, newItem)}
            recommendations={recommendations[meal]}
            onLoadRecommendations={() => handleLoadRecommendations(meal)}
            onAddItem={(item) => handleAddItem(meal, item)}
            onRemoveItem={(itemId) => handleRemoveItem(meal, itemId)}
            onServingsChange={(itemId, n) => handleServingsChange(meal, itemId, n)}
            isConfirmed={confirmedMeals[meal]}
            isPending={pendingMeals[meal]}
            isConfirming={confirmingMeals[meal]}
            onConfirm={() => handleConfirmMeal(meal)}
            onUndo={() => handleUndo(meal)}
            headerExtra={meal === 'breakfast' && !isViewingPast ? (
              <button type="button" className="meal-chip" onClick={() => setSkipBreakfast(true)}>I skip breakfast</button>
            ) : meal === 'dinner' ? (
              <label className="meal-switch">
                <input type="checkbox" role="switch" checked={false} onChange={() => setDinnerOut(viewDate, true)} />
                <span>Eating out</span>
              </label>
            ) : null}
          />
          )}
          {athleteOn && renderSnack(SNACK_SLOT_AFTER[meal], meal)}
          </Fragment>
        ))}

        <button className="fb-trigger" onClick={() => setShowFeedback(true)}>
          Something wrong? Tell us
        </button>
      </div>
      )}

      {pendingRating && (
        <RatingSheet
          meal={pendingRating.meal}
          items={pendingRating.items}
          historyRowId={confirmedMealIds[pendingRating.meal]}
          onDefer={pendingRating.queued ? (extras) => handleDeferExtras(pendingRating, extras) : null}
          diningHall={menu?.locations?.[pendingRating.locationId]?.shortName ?? null}
          onClose={handleRatingClose}
        />
      )}

      {saveError && (
        <div className="save-error" role="alert" onClick={() => setSaveError(null)}>
          <strong>Your {saveError.meal} was not saved.</strong>
          <span>Check your connection and try again.</span>
          <small>{saveError.code}: {saveError.message}</small>
        </div>
      )}
      {showCloset && <Closet onClose={() => setShowCloset(false)} />}
      {showFeedback && <FeedbackSheet onClose={() => setShowFeedback(false)} />}

      {showConfetti && <Confetti onDone={() => setShowConfetti(false)} />}

      {showStreakCelebration && loud && (
        <LoudStreak streak={streak.currentStreak} onDismiss={handleStreakCelebrationDismiss} />
      )}
      {demoStreak > 0 && <LoudStreak streak={demoStreak} onDismiss={() => setDemoStreak(0)} />}
      {showStreakCelebration && !loud && (
        <StreakCelebration
          streak={streak.currentStreak}
          onDismiss={handleStreakCelebrationDismiss}
        />
      )}

      {newBadge && !loud && (
        <BadgeCelebration
          badge={newBadge}
          onDismiss={() => setNewBadge(null)}
        />
      )}

    </div>
  );
}
