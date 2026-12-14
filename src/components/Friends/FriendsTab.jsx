import { useState, useEffect, useMemo } from 'react';
import { useRefreshOnShow } from '../../lib/useRefreshOnShow';
import { useFriends, refreshFriends } from '../../lib/friendsStore';
import { clearHere, setSharing, endFriend, blockFriend, getDuoStreak, getDuoQuests, claimDuoQuest, getDuoPerks, ackPlate } from '../../lib/duo';
import { claimWeeks, groupQuests, questText } from '../../data/duoQuests';
import { isBentoPlate } from '../../data/plateRoles';
import { fetchConfirmedMeals } from '../../lib/db';
import { loadCostume } from '../../lib/mascotOutfit';
import { loadHints } from '../../lib/duoHints';
import { useRatings } from '../../context/RatingsContext';
import Mascot from '../Mascot/Mascot';
import { hereNow, presenceLine, minutesLeft, clockSpoken, durationLabel } from '../../data/duo';
import { getUniversityConfig, getSelectableLocations } from '../../services/menuFetcher';
import FeedbackSheet from '../Feedback/FeedbackSheet';
import '../Feedback/FeedbackSheet.css';
import InviteSheet from './InviteSheet';
import HereSheet from './HereSheet';
import MysteryPlateSheet from './MysteryPlateSheet';
import RainbowPlateSheet from './RainbowPlateSheet';
import SimpleQuestSheet from './SimpleQuestSheet';
import NominateSheet from './NominateSheet';
import './Friends.css';
import { loudOn } from '../Loud/loudFlag';
import '../Loud/loud.css';
import '../Loud/loud-buddies.css';

const LOUD = loudOn();

/* The Friends tab.
 *
 * Top to bottom: who is out now, the I'm here button, then everyone you are
 * friends with, each with the streak you share. With no friends it is a single
 * invitation. Managing a friend (sharing, remove, block) lives on their row.
 *
 * Hidden entirely until migration 043 has been run (BottomNav drops the tab). */
const HERE_KEY = 'bento_duo_here';

function readHere() {
  try {
    const h = JSON.parse(localStorage.getItem(HERE_KEY) || 'null');
    return h && minutesLeft(h.until) > 0 ? h : null;
  } catch { return null; }
}

/* The dining halls of this person's school, for the I'm here sheet. */
function hallsFor(university) {
  try {
    return Object.values(getSelectableLocations(getUniversityConfig(university)))
      .map((l) => ({ id: l.id, name: l.shortName ?? l.name }))
      .filter((h) => h.name);
  } catch { return []; }
}

// The buddy list gets a search box once it is long enough to scroll past.
const BUDDY_SEARCH_FROM = 6;

export default function FriendsTab() {
  const { status, friends, me } = useFriends();
  const [sheet, setSheet] = useState(null);       // 'invite' | 'here'
  const [questSheet, setQuestSheet] = useState(null);   // { kind, friend0 } for a quest that needs a buddy or a pick
  const { rateItem } = useRatings();
  const [here, setHere] = useState(readHere);
  const [now, setNow] = useState(() => Date.now());
  const [streaks, setStreaks] = useState({});     // friend id -> number
  const [quests, setQuests] = useState({});       // friend id -> { [weekStart]: rows }
  const [claimNote, setClaimNote] = useState(null);
  const [perks, setPerks] = useState(null);
  useEffect(() => { getDuoPerks().then(setPerks); }, []);
  const [open, setOpen] = useState(null);         // friend id with tools showing
  const [buddyQuery, setBuddyQuery] = useState('');
  const [confirm, setConfirm] = useState(null);   // { id, kind }
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null);     // a friend row being reported

  // Keeps "12:42" rows and the 90 minute window honest without a refresh.
  useEffect(() => {
    const t = setInterval(() => { setNow(Date.now()); setHere(readHere()); }, 30000);
    return () => clearInterval(t);
  }, []);

  // The shared streak and the buddy quests for each friend. A few small calls each,
  // only when the list changes, and never offline.
  const ids = friends.map((f) => f.friend_id).join(',');
  const shownFriends = useMemo(() => {
    const q = buddyQuery.trim().toLowerCase();
    if (!q || friends.length < BUDDY_SEARCH_FROM) return friends;
    return friends.filter((f) => (f.display_name || '').toLowerCase().includes(q));
  }, [friends, buddyQuery]);
  const weeks = useMemo(() => claimWeeks(new Date(now)), [now]);
  const loadFor = async (id) => {
    const [s, cur, prev] = await Promise.all([
      getDuoStreak(id), getDuoQuests(id, weeks.thisWeek), getDuoQuests(id, weeks.lastWeek),
    ]);
    // null means the quests could not be read at all, which is shown, not hidden.
    const unreadable = cur === null && prev === null;
    return [id, s?.streak ?? 0, unreadable ? null : { [weeks.thisWeek]: cur ?? [], [weeks.lastWeek]: prev ?? [] }];
  };
  useEffect(() => {
    if (!ids || status !== 'ok') return undefined;
    let stopped = false;
    Promise.all(ids.split(',').map(loadFor)).then((rows) => {
      if (stopped) return;
      setStreaks(Object.fromEntries(rows.map(([id, n]) => [id, n])));
      setQuests(Object.fromEntries(rows.map(([id, , q]) => [id, q])));
    });
    return () => { stopped = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, status, weeks.thisWeek]);

  const claim = async (friendId, questId, week) => {
    setBusy(true);
    const res = await claimDuoQuest(friendId, questId, week);
    if (res.ok) {
      const [, n, q] = await loadFor(friendId);
      setStreaks((p) => ({ ...p, [friendId]: n }));
      setQuests((p) => ({ ...p, [friendId]: q }));
      const total = await getDuoPerks();
      setPerks(total);
      setClaimNote(total === 1
        ? "Claimed. Bento's colors are unlocked. Open Bento's closet on Today to pick one."
        : 'Claimed.');
    } else {
      setClaimNote(res.status === 'already' ? 'Already claimed.' : 'That quest is not finished yet.');
    }
    setBusy(false);
  };

  const reloadQuests = () => Promise.all(ids.split(',').map(loadFor))
    .then((rows) => { setQuests(Object.fromEntries(rows.map(([id, , q]) => [id, q]))); loadHints(); });
  // Which sheet a quest opens, and which of them can start with the buddy already chosen.
  const SHEET_FOR = {
    mystery_plate: 'plate', rainbow_plate: 'rainbow', bento_plate: 'bento',
    pick_of_week: 'nominate', cover_me: 'cover', twin_day: 'twin', outfit_swap: 'outfit',
  };
  const openQuest = (g) => {
    const withBuddy = g.action === 'pick' || g.action === 'nominate';           // your buddy went first
    setQuestSheet({ kind: SHEET_FOR[g.quest.id], friend0: withBuddy ? friends.find((f) => f.friend_id === g.friendId) ?? null : null });
  };
  const say = (text) => setClaimNote(text);

  // The tabs stay mounted, so quest progress was only read when the buddy list changed. A dish rated on the Ratings tab, or a
  // buddy's tap, never showed here until the app was reopened. Read again when this tab comes into view or the app comes
  // back to the front, and every 90 seconds while it is showing.
  const pageRef = useRefreshOnShow(() => { if (ids && status === 'ok') reloadQuests(); }, { minGapMs: 15000, everyMs: 90000, deps: [status] });
  // "I did it" for Rainbow plate and Bento plate. For Bento plate the dishes are checked here first, so the tap is honest.
  const tapQuest = async (g) => {
    setBusy(true); say(null);
    if (g.quest.id === 'bento_plate') {
      const days = [0, 1].map((n) => { const d = new Date(Date.now() - n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
      const meals = await Promise.all(days.map((d) => fetchConfirmedMeals(d)));
      const ok = meals.some((m) => m && Object.values(m).some((meal) => meal && isBentoPlate(meal.items)));
      if (!ok) { say('Confirm a meal with a protein, a vegetable and a grain on Today first.'); setBusy(false); return; }
    }
    const res = await ackPlate(g.friendId, g.quest.id);
    if (res.ok || res.status === 'no_pick') await reloadQuests();   // an ended quest goes back to Start
    say(res.ok ? null : res.status === 'no_meal' ? 'Confirm a meal on Today first, then tap I did it.'
      : res.status === 'no_pick' ? 'That one ended. Start a new one.' : 'Could not save that. Try again.');
    setBusy(false);
  };
  const approve = async (g) => {
    setBusy(true); say(null);
    const res = await ackPlate(g.friendId, g.quest.id);
    if (res.ok) { await reloadQuests(); await loadCostume(); say('Agreed. Bento dresses up for the day.'); }
    else if (res.status === 'no_pick') { await reloadQuests(); say('That one ended. Start a new one.'); }
    else say('Could not save that. Try again.');
    setBusy(false);
  };
  const rate = async (g, stars) => {
    setBusy(true); say(null);
    await rateItem({ id: g.detailId, name: g.detail }, stars, null);
    await reloadQuests();
    setBusy(false);
  };

  const halls = useMemo(() => hallsFor(me?.university), [me?.university]);
  const out = useMemo(() => hereNow(friends, now), [friends, now]);
  const questList = useMemo(() => groupQuests(friends, quests, weeks), [friends, quests, weeks]);
  const questsUnreadable = friends.length > 0 && friends.every((f) => quests[f.friend_id] === null);

  if (status === 'idle') return <div className="ft-page" ref={pageRef}><p className="fr-note">Loading…</p></div>;

  const sent = ({ hall, meal, reached, minutes }) => {
    const at = Date.now();
    const h = { hall, meal, at, until: at + minutes * 60000, reached };
    try { localStorage.setItem(HERE_KEY, JSON.stringify(h)); } catch { /* ignore */ }
    setHere(h); setSheet(null);
  };
  const left = async () => {
    await clearHere();
    try { localStorage.removeItem(HERE_KEY); } catch { /* ignore */ }
    setHere(null);
  };
  const act = async (fn) => { setBusy(true); await fn(); await refreshFriends(); setBusy(false); setConfirm(null); setOpen(null); };

  const offline = status === 'offline';

  return (
    <div className={`ft-page${LOUD ? ' loud loud-buddies' : ''}`} ref={pageRef}>
      {LOUD && <span className="loud-glow" style={{ background: 'var(--pk)', width: 240, height: 240, right: -60, top: 60 }} />}
      {LOUD && <span className="loud-glow" style={{ background: 'var(--li)', width: 200, height: 200, left: -70, top: 520 }} />}
      {LOUD && <div className="lb-top"><span>{friends.length} {friends.length === 1 ? 'buddy' : 'buddies'}</span></div>}
      {LOUD && friends.length > 0 ? (
        // With buddies, adding one more lives up top, next to the title, so it never sinks below a long list.
        <div className="lb-head">
          <h2 className="ft-title">Buddies</h2>
          <button type="button" className="lb-add" onClick={() => setSheet('invite')} disabled={offline}>
            <span aria-hidden="true">+</span> Add a buddy
          </button>
        </div>
      ) : (
        <h2 className="ft-title">Buddies</h2>
      )}

      {offline && <p className="fr-offline">No connection. Showing the last list.</p>}

      {friends.length === 0 ? (
        <section className="ft-card ft-first">
          <h3>Eat together</h3>
          <p>
            Add a buddy to see when they are at a dining hall, and keep a streak together.
            You choose when to share where you are.
          </p>
          <div className="fr-actions">
            <button className="fr-btn" onClick={() => setSheet('invite')} disabled={offline}>Invite a buddy</button>
            <button className="fr-link" onClick={() => setSheet('invite')}>Have a code?</button>
          </div>
        </section>
      ) : (
        <>
          <section className="ft-card ft-out-card">
            <h3 className="ft-section">Out now</h3>
            {out.length === 0 ? (
              <p className="fr-note" style={{ margin: 0 }}>No one is at a dining hall right now.</p>
            ) : (
              <ul className="ft-out">
                {out.map((f) => (
                  <li key={f.friend_id}>
                    <Mascot mood="happy" size={34} hop={false} outfit={f.mascot_outfit ?? null} color={f.mascot_color ?? null} />
                    <div>
                      <span className="fr-chip-name">{f.display_name}</span>
                      <span className="fr-chip-line">{presenceLine(f, now)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <button className="fr-btn ft-here" onClick={() => setSheet('here')} disabled={halls.length === 0 || offline}>
              I'm here
            </button>
            {here && (
              <div className="ft-youhere">
                <div>
                  <strong>You are at {here.hall}</strong>
                  <div className="fr-friend-sub">
                    Until {clockSpoken(here.until)} ({durationLabel(Math.round((here.until - here.at) / 60000))}).{' '}
                    {here.reached === 0 ? 'No one was told.' : `${here.reached} ${here.reached === 1 ? 'buddy knows' : 'buddies know'}.`}
                  </div>
                </div>
                <button className="fr-btn-quiet" onClick={left}>I've left</button>
              </div>
            )}
          </section>


          <section className="ft-card">
            <h3 className="ft-section">Quests</h3>
            {questsUnreadable && <p className="fr-note">Quests could not load. Pull down to try again, or reopen the app.</p>}
            {questList.length > 0 && (
              <>
                <p className="ft-quests-head">
                  Finish one with a buddy, then tap Claim. Quests reset every Monday.
                  {perks === 0 ? " Your first claim unlocks Bento's colors." : ''}
                </p>
                <ul className="qd-list">
                  {questList.map((g) => {
                    const t = questText(g);
                    return (
                    <li key={`${g.quest.id}-${g.week}`} className={`qd-card ${g.state}${g.quest.fun ? ' fun' : ''}${g.action === 'claim' ? ' can-claim' : ''}`}>
                      <span className="qd-emoji" aria-hidden="true">{g.quest.emoji}</span>
                      <div className="qd-body">
                        <span className="qd-title">{g.quest.title}</span>
                        <span className="qd-what">{t.what}</span>
                        <span className="qd-bar" aria-hidden="true">
                          <i style={{ width: `${Math.round((Math.min(g.progress, g.target) / (g.target || 1)) * 100)}%` }} />
                        </span>
                        <span className="qd-meta">{t.meta}</span>
                        {g.action === 'rate' && (
                          <span className="qd-stars" role="group" aria-label={`Rate ${g.detail}`}>
                            {[1, 2, 3, 4, 5].map((n) => (
                              <button key={n} disabled={busy || offline} onClick={() => rate(g, n)} aria-label={`${n} star${n > 1 ? 's' : ''}`}>★</button>
                            ))}
                          </span>
                        )}
                      </div>
                      {(g.action === 'start' || g.action === 'pick' || g.action === 'nominate') && (
                        <button className="fr-btn" disabled={busy || offline} onClick={() => openQuest(g)}>{g.action === 'start' ? 'Start' : 'Pick'}</button>
                      )}
                      {g.action === 'tap' && <button className="fr-btn" disabled={busy || offline} onClick={() => tapQuest(g)}>I did it</button>}
                      {g.action === 'approve' && <button className="fr-btn" disabled={busy || offline} onClick={() => approve(g)}>Accept</button>}
                      {g.action === 'claim' && (
                        <button className="fr-btn" disabled={busy || offline} onClick={() => claim(g.friendId, g.quest.id, g.week)}>Claim</button>
                      )}
                      {g.state === 'claimed' && <span className="ft-claimed">Claimed</span>}
                    </li>
                    );
                  })}
                </ul>
                {claimNote && <p className="fr-ok">{claimNote}</p>}
              </>
            )}
          </section>

          <section className="ft-card">
            <h3 className="ft-section">Your buddies{friends.length > 3 ? ` · ${friends.length}` : ''}</h3>
            {friends.length >= BUDDY_SEARCH_FROM && (
              <input type="search" className="fr-search" placeholder="Search your buddies" aria-label="Search your buddies"
                     value={buddyQuery} onChange={(e) => setBuddyQuery(e.target.value)}
                     autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" />
            )}
            {shownFriends.length === 0 && (
              <p className="fr-note" style={{ margin: '4px 2px 0' }}>No buddy matches "{buddyQuery.trim()}".</p>
            )}
            <div className="fr-list" style={{ marginTop: 0 }}>
              {shownFriends.map((f) => {
                const n = streaks[f.friend_id];
                const isOpen = open === f.friend_id;
                return (
                  <div key={f.friend_id} className="fr-friend">
                    <div className="fr-friend-top">
                      <div className="ft-who">
                        <Mascot mood="happy" size={40} hop={false} outfit={f.mascot_outfit ?? null} color={f.mascot_color ?? null} />
                        <div>
                          <div className="fr-friend-name">{f.display_name}</div>
                          <div className="fr-friend-sub">
                            {n === undefined ? ' ' : n > 0 ? `${n}-day streak together` : 'No shared streak yet'}
                          </div>
                        </div>
                      </div>
                      <button className="fr-btn-quiet" aria-expanded={isOpen}
                              onClick={() => { setOpen(isOpen ? null : f.friend_id); setConfirm(null); }}>
                        {isOpen ? 'Done' : 'Manage'}
                      </button>
                    </div>
                    {isOpen && (
                      <>
                        <div className="fr-friend-tools">
                          <label className="fr-switch">
                            <input type="checkbox" checked={f.i_share !== false} disabled={busy || offline}
                                   onChange={(e) => act(() => setSharing(f.friend_id, e.target.checked))} />
                            Share I'm here with {f.display_name}
                          </label>
                        </div>
                        {confirm?.id === f.friend_id ? (
                          <div className="fr-friend-tools">
                            <span className="fr-note" style={{ margin: 0 }}>
                              {confirm.kind === 'block'
                                ? `Block ${f.display_name}? They cannot add you again.`
                                : `Remove ${f.display_name}? Your shared streak ends.`}
                            </span>
                            <button className="fr-btn-quiet fr-btn-danger" disabled={busy}
                                    onClick={() => act(() => (confirm.kind === 'block' ? blockFriend(f.friend_id) : endFriend(f.friend_id)))}>
                              {confirm.kind === 'block' ? 'Block' : 'Remove'}
                            </button>
                            <button className="fr-btn-quiet" onClick={() => setConfirm(null)}>Cancel</button>
                          </div>
                        ) : (
                          <div className="fr-friend-tools">
                            <button className="fr-btn-quiet" disabled={offline} onClick={() => setConfirm({ id: f.friend_id, kind: 'end' })}>Remove</button>
                            <button className="fr-btn-quiet" disabled={offline} onClick={() => setConfirm({ id: f.friend_id, kind: 'block' })}>Block</button>
                            <button className="fr-btn-quiet" onClick={() => setReport(f)}>Report</button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
            {!LOUD && (
              <div className="fr-actions">
                <button className="fr-btn-quiet" onClick={() => setSheet('invite')} disabled={offline}>Add a buddy</button>
              </div>
            )}
          </section>
        </>
      )}

      {report && (
        <FeedbackSheet
          onClose={() => setReport(null)}
          initialTopic="Report a buddy"
          initialMessage={`Buddy: ${report.display_name}\nWhat happened: `}
        />
      )}
      {sheet === 'invite' && <InviteSheet onClose={() => setSheet(null)} />}
      {questSheet?.kind === 'plate' && (
        <MysteryPlateSheet friend0={questSheet.friend0} friends={friends} university={me?.university ?? 'brandeis'}
                           onClose={() => setQuestSheet(null)} onPicked={reloadQuests} />
      )}
      {questSheet?.kind === 'rainbow' && <RainbowPlateSheet friends={friends} onClose={() => setQuestSheet(null)} onPicked={reloadQuests} />}
      {questSheet?.kind === 'nominate' && (
        <NominateSheet friends={friends} friend0={questSheet.friend0} onClose={() => setQuestSheet(null)} onDone={reloadQuests} />
      )}
      {['bento', 'cover', 'twin', 'outfit'].includes(questSheet?.kind) && (
        <SimpleQuestSheet kind={questSheet.kind} friends={friends} onClose={() => setQuestSheet(null)} onDone={reloadQuests} />
      )}
      {sheet === 'here' && <HereSheet halls={halls} friends={friends} onClose={() => setSheet(null)} onSent={sent} />}
    </div>
  );
}
