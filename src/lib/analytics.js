/* Product analytics (PostHog). Student app only.
 *
 * What it records: app opens, which screen is showing, how long the app stays in
 * the foreground, and a short list of named actions (meal confirmed, dish rated,
 * post written). Events are tied to the Supabase user id, never an email or name.
 *
 * What it does not do, on purpose:
 *  - No session recording. Bento holds dietary and health information.
 *  - No autocapture of clicks or text. Only the events below, so the data stays
 *    readable and well inside the free tier.
 *  - No extra scripts fetched from PostHog at runtime. The iOS app runs a bundled
 *    copy of this code, and pulling code from elsewhere would break that.
 *  - Nothing on Pulse, the moderator page or the researcher dashboard. Those are
 *    staff tools, not student behaviour.
 *
 * On only on bentodining.com and in the native app. Off in local dev and on
 * preview deploys unless VITE_POSTHOG_DEV is set, so testing never pollutes the
 * numbers.
 *
 * Every call is wrapped: analytics must never break the app. */

import { Capacitor } from '@capacitor/core';
import { version } from '../../package.json';

// The project token is write-only and meant to ship in public apps (PostHog
// says so on the settings page). It lives here, not only in Vercel, because
// the iOS app is built on a laptop and in GitHub Actions, where Vercel's
// variables do not reach. VITE_POSTHOG_KEY overrides it.
const KEY  = import.meta.env.VITE_POSTHOG_KEY || 'phc_zW8fmedbMGnQMBfenpQ8xFsZtFKCc7cwsut3g4oPR2Ax';
const HOST = import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com';
const STAFF_PATHS = /^\/(admin|moderator|research)(\/|$)/;
// Only the real site and the app count. Vercel preview deploys and anything
// else served from another host stay out of the numbers.
const LIVE_HOST = /(^|\.)bentodining\.com$/;

let on = false;
let foregroundSince = null;
let lastScreen = null;

/** Where this open came from: the iOS app, the Android/desktop home-screen app, or a browser tab. */
export function platform() {
  if (Capacitor.isNativePlatform()) return Capacitor.getPlatform() === 'ios' ? 'ios_app' : 'android_app';
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
  return standalone ? 'web_app' : 'website';
}

/* URLs can carry secrets: a password-reset link puts sign-in tokens in the
 * hash, invite and study links put codes in the path. PostHog attaches the
 * page URL and referrer to every event, so each one is cut down to its path,
 * with codes replaced, before it leaves the device. */
const CODE_PATHS = /\/(admin\/join|join|start)\/[^/?#]+/g;
export function cleanUrl(value) {
  if (typeof value !== 'string' || !value) return value;
  try {
    const u = new URL(value, 'https://bentodining.com');
    return `${u.protocol}//${u.host}${u.pathname.replace(CODE_PATHS, '/$1/:code')}`;
  } catch {
    return null;
  }
}
const URL_PROPS = ['$current_url', '$pathname', '$referrer', '$initial_current_url', '$initial_referrer', '$initial_pathname'];
function scrub(event) {
  if (!event) return event;
  for (const bag of [event.properties, event.$set, event.$set_once]) {
    if (!bag) continue;
    for (const k of URL_PROPS) {
      if (k in bag && bag[k] !== '$direct') bag[k] = k.endsWith('pathname') ? cleanUrl(bag[k])?.replace(/^https?:\/\/[^/]+/, '') : cleanUrl(bag[k]);
    }
  }
  return event;
}

/* PostHog is about 130 KB compressed. It used to sit in the main bundle, so every cold start downloaded and parsed it
 * before the first frame (13 Dec 2026: 4s to first paint on a phone). Now it loads once the page has drawn. Calls made
 * before then wait in a queue and run in order when it arrives. */
let posthog = null;
const queue = [];

function safe(fn) {
  return (...args) => {
    if (!on) return;
    if (!posthog) { if (queue.length < 100) queue.push(() => fn(...args)); return; }
    try { fn(...args); } catch { /* never let analytics break the app */ }
  };
}

function afterFirstPaint(cb) {
  const idle = window.requestIdleCallback ?? ((f) => setTimeout(f, 1500));
  requestAnimationFrame(() => idle(cb, { timeout: 4000 }));
}

export function initAnalytics() {
  if (on || !KEY) return;
  if (import.meta.env.VITE_UI_MOCK) return;
  if (import.meta.env.DEV && !import.meta.env.VITE_POSTHOG_DEV) return;
  if (STAFF_PATHS.test(window.location.pathname)) return;
  if (!Capacitor.isNativePlatform() && !LIVE_HOST.test(window.location.hostname)
      && !import.meta.env.VITE_POSTHOG_DEV) return;
  on = true;
  afterFirstPaint(() => import('posthog-js').then(({ default: ph }) => {
    ph.init(KEY, {
      api_host: HOST,
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      disable_session_recording: true,
      disable_surveys: true,
      disable_external_dependency_loading: true,
      advanced_disable_feature_flags: true,
      persistence: 'localStorage',
      before_send: scrub,
      // Anonymous visitors to the website are counted, but get no person profile
      // until they sign in.
      person_profiles: 'identified_only',
    });
    ph.register({ platform: platform(), app_version: version });
    posthog = ph;
    for (const run of queue.splice(0)) { try { run(); } catch { /* skip */ } }
  }).catch(() => { on = false; queue.length = 0; }));

  // A cold launch is an open. So is coming back after the app was put away.
  foregroundSince = Date.now();
  track('app_opened', { cold_start: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (foregroundSince) {
        track('app_backgrounded', {
          seconds_in_foreground: Math.round((Date.now() - foregroundSince) / 1000),
          screen: lastScreen,
        });
      }
      foregroundSince = null;
    } else if (!foregroundSince) {
      foregroundSince = Date.now();
      track('app_opened', { cold_start: false });
    }
  });
}

export const track = safe((event, props) => {
  posthog.capture(event, props);
});

/** The screen now showing. Only sends when it changes. */
export const trackScreen = safe((name) => {
  if (!name || name === lastScreen) return;
  lastScreen = name;
  posthog.capture('screen_viewed', { screen: name });
});

/** Tie this device's events to the signed-in student. Called on every session load. */
export const identify = safe((user) => {
  if (!user?.id) return;
  if (posthog.get_distinct_id() === user.id) return;
  posthog.identify(user.id, undefined, {
    // Lets retention be read from the real sign-up date, not from the day
    // analytics was switched on.
    signed_up_at: user.created_at,
  });
});

/** Person properties that can change, such as the student's school. */
export const setPerson = safe((props) => {
  posthog.setPersonProperties(props);
});

/** Sign-out: start a fresh anonymous id so the next account is not merged in. */
export const resetAnalytics = safe(() => {
  lastScreen = null;
  posthog.reset();
});
