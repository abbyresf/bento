import { useState, useEffect, useRef } from 'react';
import FoodItem from './FoodItem';
import { servingsOf, formatServing, MAX_SERVINGS } from '../../utils/servingSize.js';
import MenuBrowser from './MenuBrowser';
import { STATIONS } from '../../data/mockMenu';
import { useNutritionDisplay } from '../../context/NutritionDisplayContext';
import CountUp from '../common/CountUp';
import { haptics } from '../../lib/haptics';
import './MealCard.css';
import { formatRange } from '../../utils/mealHours';

const CATEGORY_ORDER = ['breakfast', 'entree', 'grill', 'deli', 'pizza', 'allgood', 'sides', 'soup', 'salad', 'bakery', 'beverage'];

function groupItemsByStation(items) {
  const groups = {};
  items.forEach((item, index) => {
    const station = item.station || 'entree';
    if (!groups[station]) groups[station] = [];
    groups[station].push({ item, index });
  });
  return Object.entries(groups).sort(([a], [b]) => {
    const ai = CATEGORY_ORDER.indexOf(a);
    const bi = CATEGORY_ORDER.indexOf(b);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
}

function LocationPicker({ locationOptions, selectedLocation, onLocationChange, openByLocation, hasMenuByLocation, failedByLocation }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const current = locationOptions.find(l => l.id === selectedLocation);
  // A hall whose menu failed to download is NOT closed. Conflating the two put
  // a padlock and "Closed today" on halls that were open and serving, and
  // disabled the option so nobody could select it and try again.
  const failedFor = (id) => failedByLocation?.[id] === true;
  const closedFor = (id) => !failedFor(id)
    && (openByLocation[id] === false || hasMenuByLocation[id] === false);
  const isClosed = closedFor(selectedLocation);

  return (
    <div className="location-picker" ref={ref} onClick={e => e.stopPropagation()}>
      <button
        className={`location-picker-btn ${open ? 'open' : ''}`}
        onClick={() => setOpen(p => !p)}
      >
        {current?.label}
        {isClosed && <span className="closed-dot" title="Closed today" />}
        <svg className={`picker-chevron ${open ? 'open' : ''}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div className="location-picker-menu">
          {locationOptions.map(loc => {
            const closed = closedFor(loc.id);
            const failed = failedFor(loc.id);
            return (
              <button
                key={loc.id}
                className={`location-picker-option ${selectedLocation === loc.id ? 'active' : ''} ${closed ? 'unavailable' : ''}`}
                onClick={() => { if (!closed) { onLocationChange(loc.id); setOpen(false); } }}
              >
                <span className="option-label">{loc.label}</span>
                {closed && <span className="option-closed">Closed</span>}
                {failed && <span className="option-failed">Didn't load</span>}
                {selectedLocation === loc.id && (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function MealCard({
  meal,
  mealTime,
  isPast,
  isFuture = false,
  locationOptions,
  locationData,
  onRetryMenu,
  customPlan,
  onBrowserDone,
  selectedLocation,
  onLocationChange,
  itemAlternatives,
  onLoadAlternatives,
  onSwapToItem,
  recommendations,
  onLoadRecommendations,
  onAddItem,
  onRemoveItem,
  onServingsChange,
  isConfirmed,
  isPending,
  isConfirming,
  onConfirm,
  onUndo,
  isKosherUser,
  restrictions,
  headerExtra,
}) {
  const display = useNutritionDisplay();
  const [collapsed, setCollapsed] = useState(isPast);
  const [expandedItem, setExpandedItem] = useState(null);
  const [showRecommendations, setShowRecommendations] = useState(false);
  const [showBrowser, setShowBrowser] = useState(false);
  const [mode, setMode] = useState(() => customPlan ? 'manual' : 'bento');

  /* These three used to be effects that called setState. Each only reacts to a
   * prop changing, which React wants done during render: setting state while
   * rendering the same component re-renders it at once, without painting the
   * stale frame an effect would. Same triggers, one render fewer.
   */
  // A meal that has just become past collapses. One that starts past already is.
  const [prevIsPast, setPrevIsPast] = useState(isPast);
  if (isPast !== prevIsPast) {
    setPrevIsPast(isPast);
    if (isPast) setCollapsed(true);
  }

  // Confirming a meal collapses it. `null` so the first render also counts, as
  // the effect's mount run did.
  const [seenConfirmed, setSeenConfirmed] = useState(null);
  if (isConfirmed !== seenConfirmed) {
    setSeenConfirmed(isConfirmed);
    if (isConfirmed) setCollapsed(true);
  }

  // Switching hall closes the recommendations panel.
  const [seenLocation, setSeenLocation] = useState(selectedLocation);
  if (selectedLocation !== seenLocation) {
    setSeenLocation(selectedLocation);
    setShowRecommendations(false);
  }

  const plansByLocation     = Object.fromEntries((locationOptions ?? []).map(l => [l.id, locationData?.[l.id]?.plan]));
  const openByLocation      = Object.fromEntries((locationOptions ?? []).map(l => [l.id, locationData?.[l.id]?.isOpen ?? true]));
  const rawItemsByLocation  = Object.fromEntries((locationOptions ?? []).map(l => [l.id, locationData?.[l.id]?.rawItems ?? []]));
  const hasMenuByLocation   = Object.fromEntries((locationOptions ?? []).map(l => [l.id, (locationData?.[l.id]?.rawCount ?? 0) > 0]));
  const failedByLocation    = Object.fromEntries((locationOptions ?? []).map(l => [l.id, locationData?.[l.id]?.fetchFailed === true]));
  const currentLocationFailed = failedByLocation[selectedLocation] === true;
  const currentRawCount     = locationData?.[selectedLocation]?.rawCount ?? 0;
  const firstLocId          = locationOptions?.[0]?.id;
  const bentoPlan           = plansByLocation[selectedLocation] ?? (firstLocId ? plansByLocation[firstLocId] : undefined);
  const isCurrentLocationOpen = openByLocation[selectedLocation] ?? true;
  const locationLabel       = (locationOptions ?? []).find(l => l.id === selectedLocation)?.label ?? selectedLocation;

  // Totals shown in footer depend on mode.
  //
  // In Build My Plate the totals are the student's own plate and nothing else.
  // With nothing chosen yet that is zero. It used to fall through to Bento's
  // Pick when the plate was empty, so an empty plate showed 520 cal and the
  // pick's macros, which read as if those were already on it.
  const EMPTY_TOTALS = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  // Nothing on the plate yet, either no custom plate at all or one with no items.
  const emptyCustomPlate = mode === 'manual' && !(customPlan?.items?.length > 0);
  const footerTotals = mode === 'manual'
    ? (customPlan?.totals ?? EMPTY_TOTALS)
    : (bentoPlan?.totals ?? EMPTY_TOTALS);

  useEffect(() => {
    if (showRecommendations && recommendations === null) onLoadRecommendations?.();
  }, [showRecommendations]); // eslint-disable-line

  if (!bentoPlan && !Object.values(plansByLocation).some(Boolean)) return null;

  // No location is wholly kosher any more — the kosher table is one of two
  // inside Sherman — so the badge is earned by the plate itself, and only
  // matters to a student who keeps kosher.
  const allItemsKosher = bentoPlan?.items?.length > 0 && bentoPlan.items.every(i => i.tags?.includes('kosher'));
  const showKosherBadge = allItemsKosher && isKosherUser;

  const mealLabel = meal.charAt(0).toUpperCase() + meal.slice(1);
  const timeRange = formatRange(mealTime);

  const switchToBento = () => {
    setMode('bento');
    onBrowserDone([]); // clear any custom selection
    setShowRecommendations(false);
  };

  const switchToManual = () => {
    setMode('manual');
    setShowRecommendations(false);
  };

  // Warnings quote targets back at you ("Meal is under calorie target (65%)").
  // Someone who hid a metric should not meet it again inside a warning, so
  // those are dropped rather than reworded.
  const visibleWarnings = (bentoPlan?.warnings ?? []).filter(w => {
    if (!display.calories && /calorie/i.test(w)) return false;
    if (!display.protein && /protein/i.test(w)) return false;
    return true;
  });

  const locationAvailable = isCurrentLocationOpen && currentRawCount > 0;

  return (
    <div className={`meal-card meal-${meal} ${isPast ? 'past' : ''} ${isConfirmed ? 'confirmed' : ''} ${collapsed ? 'collapsed' : ''}`}>

      {/* ── Header ──────────────────────────────────────────── */}
      <div className="meal-card-header" onClick={() => setCollapsed(prev => !prev)} style={{ cursor: 'pointer' }}>
        <div className="meal-header-left">
          <div className="meal-title-row">
            <h3>{mealLabel}</h3>
            <span className="meal-time">{timeRange}</span>
          </div>
          {(isPast || isConfirmed) && (
            <div className="meal-badges-row">
              {isPast && !isConfirmed && <span className="past-badge">Past</span>}
              {isConfirmed && <span className="confirmed-badge">Confirmed</span>}
              {isConfirmed && isPending && <span className="pending-note">Syncs when you have signal</span>}
              {isConfirmed && (
                <button className="undo-btn" onClick={e => { e.stopPropagation(); setCollapsed(false); onUndo(); }}>Undo</button>
              )}
            </div>
          )}
          {headerExtra && !isConfirmed && (
            <div className="meal-header-extra" onClick={(e) => e.stopPropagation()}>{headerExtra}</div>
          )}
        </div>
        <div className="meal-header-right">
          <LocationPicker
            locationOptions={locationOptions ?? []}
            selectedLocation={selectedLocation}
            onLocationChange={onLocationChange}
            openByLocation={openByLocation}
            hasMenuByLocation={hasMenuByLocation}
            failedByLocation={failedByLocation}
          />
          {!isConfirmed && (
            <svg className={`collapse-chevron ${collapsed ? '' : 'open'}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          )}
        </div>
      </div>

      {/* ── Closed / no menu states ──────────────────────────── */}
      {!collapsed && !isCurrentLocationOpen && (
        <div className="location-closed">
          <span className="closed-icon">🔒</span>
          <p>Closed today</p>
          <p className="closed-sub">Try another location</p>
        </div>
      )}
      {!collapsed && isCurrentLocationOpen && currentRawCount === 0 && (
        currentLocationFailed ? (
          <div className="location-closed">
            <p>This menu didn't load.</p>
            <p className="closed-sub">
              {locationLabel} may well be open. Something went wrong fetching the menu.
            </p>
            {onRetryMenu && (
              <button className="location-retry-btn" onClick={onRetryMenu}>Retry</button>
            )}
          </div>
        ) : (
          <div className="location-closed">
            <p>No {meal} menu posted at this location today.</p>
            <p className="closed-sub">Try switching to another dining hall above.</p>
          </div>
        )
      )}

      {/* ── Mode selector ────────────────────────────────────── */}
      {!collapsed && locationAvailable && !isConfirmed && (
        <div className="meal-mode-selector">
          <button
            className={`mode-tab ${mode === 'bento' ? 'active' : ''}`}
            onClick={switchToBento}
          >
            Bento's Pick
          </button>
          <button
            className={`mode-tab ${mode === 'manual' ? 'active' : ''}`}
            onClick={switchToManual}
          >
            Build My Plate
          </button>
        </div>
      )}

      {/* ── Bento's Pick content ─────────────────────────────── */}
      {!collapsed && locationAvailable && mode === 'bento' && (
        <>
          {visibleWarnings.length > 0 && (
            <div className="meal-warnings">
              {visibleWarnings.map((warning, i) => (
                <div key={i} className="warning">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                  {warning}
                </div>
              ))}
            </div>
          )}

          <div className="meal-items">
            {(() => {
              const groups = groupItemsByStation(bentoPlan?.items ?? []);
              const showHeaders = groups.length > 1;
              return groups.map(([station, entries]) => (
                <div key={station} className="meal-category-group">
                  {showHeaders && <p className="meal-category-label">{STATIONS[station] || station}</p>}
                  {entries.map(({ item, index }) => (
                    <FoodItem
                      key={item.id}
                      item={item}
                      isExpanded={expandedItem === item.id}
                      onToggleExpand={() => setExpandedItem(prev => prev === item.id ? null : item.id)}
                      alternatives={itemAlternatives?.[`${selectedLocation}-${meal}-${index}`] ?? null}
                      onLoadAlternatives={() => onLoadAlternatives(meal, selectedLocation, index, item)}
                      onSwapToItem={(newItem) => onSwapToItem(index, newItem)}
                      onRemove={() => onRemoveItem?.(item.id)}
                      onServingsChange={(n) => onServingsChange?.(item.id, n)}
                      disabled={false}
                    />
                  ))}
                </div>
              ));
            })()}

            <div className="add-item-section">
              <button
                className={`add-item-btn ${showRecommendations ? 'active' : ''}`}
                onClick={() => setShowRecommendations(prev => !prev)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                Add to plate
              </button>
              {showRecommendations && (
                <div className="recommendations-panel">
                  <p className="recommendations-label">Recommended for you</p>
                  {recommendations === null ? (
                    <p className="recs-loading">Finding the best match…</p>
                  ) : recommendations.length === 0 ? (
                    <p className="recs-empty">No recommendations available</p>
                  ) : (
                    <div className="recommendations-list">
                      {recommendations.map(rec => (
                        <button key={rec.id} className="rec-item" onClick={() => { onAddItem?.(rec); setShowRecommendations(false); }}>
                          <div className="rec-item-info">
                            <span className="rec-name">{rec.name}</span>
                            <span className="rec-reason">{rec.reason}</span>
                          </div>
                          {display.anyVisible && (
                            <div className="rec-macros">
                              {display.calories && <span>{rec.nutrition.calories} cal</span>}
                              {display.protein && <span>{rec.nutrition.protein}g P</span>}
                              {display.carbs && <span>{rec.nutrition.carbs}g C</span>}
                              {display.fat && <span>{rec.nutrition.fat}g F</span>}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* ── Build My Plate content ───────────────────────────── */}
      {!collapsed && locationAvailable && mode === 'manual' && (
        customPlan ? (
          <div className="manual-plate">
            <div className="manual-items-list">
              {customPlan.items.map(item => {
                // A hand-built plate gets the same servings control as a
                // Bento-built one. It was missing here, so "two yogurts" was
                // only expressible on a plate you did not build yourself.
                const n = servingsOf(item);
                const label = formatServing(item.serving, n);
                return (
                  <div key={item.id} className="manual-item-row">
                    <span className="manual-item-name">
                      {item.name}
                      {label && <span className="manual-item-serving">{label}</span>}
                    </span>
                    <span className="manual-item-right">
                      {display.calories && (
                        <span className="manual-item-cal">
                          {(item.nutrition?.calories ?? 0) * n} cal
                        </span>
                      )}
                      <span className="servings-stepper" onClick={(e) => e.stopPropagation()}>
                        <button
                          className="servings-btn"
                          onClick={() => onServingsChange?.(item.id, n - 1)}
                          disabled={n <= 1}
                          aria-label={`Fewer servings of ${item.name}`}
                        >&minus;</button>
                        <span className="servings-count">{n}</span>
                        <button
                          className="servings-btn"
                          onClick={() => onServingsChange?.(item.id, n + 1)}
                          disabled={n >= MAX_SERVINGS}
                          aria-label={`More servings of ${item.name}`}
                        >+</button>
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
            <button className="edit-plate-btn" onClick={() => setShowBrowser(true)}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
              Edit selection
            </button>
          </div>
        ) : (
          <div className="manual-empty-state">
            <p className="manual-empty-text">Browse the full menu and add what you're eating</p>
            <button className="browse-menu-btn" onClick={() => setShowBrowser(true)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              Browse Menu
            </button>
          </div>
        )
      )}

      {/* ── Footer ───────────────────────────────────────────── */}
      {!collapsed && locationAvailable && (
        <div className="meal-card-footer">
          {showKosherBadge && mode === 'bento' && (
            <div className="kosher-badge">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              Kosher certified
            </div>
          )}
          {(display.calories || display.protein || display.carbs || display.fat) && (
            <div className="meal-totals">
              {display.calories && (
                <div className="total-item">
                  <span className="total-value"><CountUp value={footerTotals.calories || 0} /></span>
                  <span className="total-label">cal</span>
                </div>
              )}
              {display.protein && (
                <div className="total-item">
                  <span className="total-value"><CountUp value={footerTotals.protein || 0} suffix="g" /></span>
                  <span className="total-label">protein</span>
                </div>
              )}
              {display.carbs && (
                <div className="total-item">
                  <span className="total-value"><CountUp value={footerTotals.carbs || 0} suffix="g" /></span>
                  <span className="total-label">carbs</span>
                </div>
              )}
              {display.fat && (
                <div className="total-item">
                  <span className="total-value"><CountUp value={footerTotals.fat || 0} suffix="g" /></span>
                  <span className="total-label">fat</span>
                </div>
              )}
            </div>
          )}

          {!isConfirmed && isFuture && (
            <p className="confirm-later">You can log this meal once you have eaten it.</p>
          )}
          {!isConfirmed && !isFuture && (
            <button
              className="confirm-btn"
              onClick={() => { haptics.medium(); onConfirm(); }}
              disabled={isConfirming || emptyCustomPlate}
              title={emptyCustomPlate ? 'Browse the menu to build your plate first' : undefined}
            >
              {isConfirming ? 'Saving…' : 'I ate this'}
            </button>
          )}
        </div>
      )}

      {/* ── MenuBrowser panel ────────────────────────────────── */}
      <MenuBrowser
        key={`${meal}-${selectedLocation}`}
        meal={meal}
        locationLabel={locationLabel}
        items={rawItemsByLocation[selectedLocation]}
        restrictions={restrictions}
        initialSelected={customPlan?.items}
        onDone={(items) => { onBrowserDone(items); setShowBrowser(false); }}
        onClose={() => setShowBrowser(false)}
        className={showBrowser ? 'open' : ''}
      />
    </div>
  );
}
