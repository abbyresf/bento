import './lib/startupGuard.js'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, HashRouter } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { Analytics } from '@vercel/analytics/react'
import './index.css'
import './motion.css'
import './native.css'
import App from './App.jsx'
import { ThemeProvider } from './context/ThemeContext.jsx'
import ErrorBoundary from './components/common/ErrorBoundary.jsx'
import HalloweenGift from './components/Mascot/HalloweenGift.jsx'
import { initNativeAuthLinks } from './lib/nativeAuth'
import { initKeyboardInset } from './lib/keyboard'
import { initLiveUpdate } from './lib/liveUpdate'
import { initAnalytics } from './lib/analytics'

// Screenshot driver, design builds only. Removed from every release bundle.
if (import.meta.env.VITE_UI_MOCK) {
  try {
    localStorage.setItem('bento_splash_ts', String(Date.now()));
    localStorage.setItem('bento_install_prompted', '1');
    localStorage.setItem('bento_tutorial_done', '1');
  } catch { /* design build only */ }
  window.__shotQuery = location.search;   // the router may rewrite the URL before the driver reads it
  import('./lib/mockDriver.js');
}

/* HashRouter in the native shell, BrowserRouter on the web.
 *
 * The web keeps real paths. Switching it to hashes would turn every URL into
 * bentodining.com/#/..., breaking existing links, the /admin/join/:token invite
 * links, and the sitemap, canonical and structured data already indexed.
 *
 * The app cannot use them. Pages are served from a local scheme rather than
 * over http, and the history API that <Navigate> relies on does not work
 * against that origin, so the first redirect left a blank screen with nothing
 * rendered and nothing thrown. Hash routing needs no history entries.
 *
 * Decided by testing in the shell rather than pre-emptively, which is what
 * IOS_SPEC.md step 3 asked for.
 */
const Router = Capacitor.isNativePlatform() ? HashRouter : BrowserRouter

// Scopes src/native.css to the app, so the website is untouched.
if (Capacitor.isNativePlatform()) document.documentElement.classList.add('is-native')

// Listens for the Google sign-in redirect on native. Does nothing on the web.
initNativeAuthLinks()
initKeyboardInset()
// Confirms a live-updated bundle drew the app, or lets Capgo roll it back.
// Not a bare CapacitorUpdater.notifyAppReady() at the bottom of this file, which
// Capgo's onboarding adds: that fires before anything is drawn, so a bundle
// that renders a blank screen would still be marked good.
initLiveUpdate()
// Student usage analytics. Off without a key, in dev, and on staff pages.
initAnalytics()

// Above the router: App returns early for auth, landing and onboarding, so a
// provider mounted inside it would leave those screens untethered to the theme.
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <Router>
          <App />
          <HalloweenGift />
          {/* The script loads from /_vercel/insights, which does not exist in
              the shell's local origin and 404s on every launch. */}
          {!Capacitor.isNativePlatform() && <Analytics />}
        </Router>
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>,
)

// The boot shell in index.html shows the logo from the first frame. Once React has drawn, it fades out. The splash
// skips its own fade-in when the shell was there, so the logo stays put instead of blinking.
const bootShell = document.getElementById('boot-shell')
if (bootShell) {
  document.documentElement.classList.add('boot-shown')
  let gone = false
  const hide = () => {
    if (gone) return
    gone = true
    bootShell.classList.add('boot-gone')
    setTimeout(() => bootShell.remove(), 250)
  }
  // Two frames after render is when React has painted. Frames stop in a background tab, so a timer backs it up.
  requestAnimationFrame(() => requestAnimationFrame(hide))
  setTimeout(hide, 300)
}
