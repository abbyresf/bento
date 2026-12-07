import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// Dev-only middleware that replicates api/tufts.js for local testing.
// In production, the Vercel serverless function handles /api/tufts.
/* Runs the real serverless handlers for the newer schools under `vite` dev, so the app can be tried locally.
   Without SUPABASE_SERVICE_ROLE_KEY they skip menu_cache and fetch the dining site directly. */
function apiDevPlugin() {
  const ROUTES = { '/api/bonappetit': './api/bonappetit.js', '/api/berkeley': './api/berkeley.js' };
  return {
    name: 'api-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const route = Object.keys(ROUTES).find((r) => req.url === r || req.url?.startsWith(`${r}?`));
        if (!route) return next();
        try {
          const { default: handler } = await server.ssrLoadModule(ROUTES[route]);
          const shim = {
            status(code) { res.statusCode = code; return shim; },
            setHeader(k, v) { res.setHeader(k, v); return shim; },
            json(body) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); return shim; },
            send(body) { res.end(body); return shim; },
          };
          await handler(req, shim);
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: err.message }));
        }
      });
    },
  };
}

function tuftsDevPlugin() {
  const ALLOWED = new Set(['carmichael-dining-hall', 'dewick-dining']);
  const MEALS   = ['breakfast', 'lunch', 'dinner'];

  function nutrisliceUrl(slug, meal, dateStr) {
    const [y, m, d] = dateStr.split('-');
    return `https://tufts.api.nutrislice.com/menu/api/weeks/school/${slug}/menu-type/${meal}/${y}/${m}/${d}/?format=json`;
  }

  function extractDay(weekly, dateStr) {
    if (!weekly?.days) return [];
    const day = weekly.days.find(d => d.date === dateStr);
    return (day?.menu_items ?? []).map(i => i.food).filter(f => f?.name);
  }

  return {
    name: 'tufts-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/tufts')) return next();
        const url    = new URL(req.url, 'http://localhost');
        const slug   = url.searchParams.get('slug');
        const date   = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
        if (!slug || !ALLOWED.has(slug)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Unknown dining location' }));
        }
        try {
          const results = await Promise.all(
            MEALS.map(meal =>
              fetch(nutrisliceUrl(slug, meal, date), {
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Bento/1.0)' },
              }).then(r => r.ok ? r.json() : null).catch(() => null)
            )
          );
          const body = JSON.stringify({
            date, slug,
            meals: Object.fromEntries(MEALS.map((meal, i) => [meal, extractDay(results[i], date)])),
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(body);
        } catch (err) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Tufts fetch failed', detail: err.message }));
        }
      });
    },
  };
}

// Swaps the Supabase client for a stub, in the prerender build only.
//
// The real module assumes a browser. Without VITE_SUPABASE_* it builds a DOM
// node to show an error, and Node has no document, so the prerender died on
// Vercel (which has no .env.local) while passing locally. Nothing rendered
// statically touches the database, so the prerender needs the import to
// resolve and nothing more.
//
// A resolveId hook rather than resolve.alias: aliases match the import
// specifier, and db.js imports the bare './supabase'. This matches the file it
// resolves to, so it cannot catch anything else by accident.
function stubSupabaseForPrerender() {
  return {
    name: 'stub-supabase-for-prerender',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved && /[\\/]src[\\/]lib[\\/]supabase\.js$/.test(resolved.id)) {
        return this.resolve('/src/lib/supabase.prerender-stub.js', importer, {
          ...options,
          skipSelf: true,
        });
      }
      return null;
    },
  };
}

export default defineConfig(({ isSsrBuild, mode }) => ({
  plugins: [
    isSsrBuild && stubSupabaseForPrerender(),
    tuftsDevPlugin(),
    apiDevPlugin(),
    react(),
    VitePWA({
      // `vite build --mode native` is what feeds the iOS shell. The service
      // worker does nothing there except serve stale assets: the app files
      // already live inside the binary and only change with a new build.
      // `disable` stops both the worker and the registration script that the
      // plugin injects into index.html.
      disable: mode === 'native',
      registerType: 'autoUpdate',
      includeAssets: ['icons/icon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Bento: College Dining',
        short_name: 'Bento',
        description: 'Personalized daily meal plans from your campus dining halls',
        theme_color: '#243b55',
        background_color: '#faf7f4',
        display: 'standalone',
        orientation: 'portrait',
        scope: '/',
        start_url: '/app',
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        // The marketing pages' screenshots and photos load from the network when a landing page opens. Precaching them put
        // about 3 MB in every install and every update of the app shell, for pictures a student using the app never sees.
        globIgnores: ['logo.png', 'screenshots/**', 'team-*', 'bentopulse.png'],
        // Without this, the SW answers address-bar navigations to /api/* with
        // the cached app shell, so hitting /api/health in a browser boots the
        // React app and bounces to /app instead of returning the JSON.
        navigateFallbackDenylist: [/^\/api\//, /^\/beta\//],
        // Push handlers live in their own file so the build strategy stays
        // generateSW — Workbox keeps owning caching, this only adds push.
        importScripts: ['/push-sw.js'],
        runtimeCaching: [
          {
            // Cache the dining pages for offline fallback.
            urlPattern: /\/api\/(dining|tufts)/,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'dining-menu',
              // These responses are raw menu HTML and run 6 MB each once
              // decompressed. Measured on a browser that had requested six of
              // them: 36.2 MB in this cache alone. With only an age limit and
              // no entry cap, a student browsing a few days across three halls
              // reached hundreds of megabytes, and nothing reclaimed it for a
              // full day. Past that point Safari starts evicting the origin,
              // which takes the precached app shell with it, so the whole app
              // reloads from the network and every screen feels slow.
              //
              // Eight entries covers today and tomorrow across every hall at
              // both schools, which is all the offline fallback ever needs.
              // purgeOnQuotaError lets Workbox drop this cache rather than let
              // the browser evict the app shell when storage runs short.
              expiration: {
                maxEntries: 8,
                maxAgeSeconds: 60 * 60 * 24, // 1 day
                purgeOnQuotaError: true,
              },
              // A cold upstream fetch has been measured at 12s. Past 20s the
              // cached copy is better than a spinner.
              networkTimeoutSeconds: 20,
            },
          },
        ],
      },
    }),
  ],
  server: {
    host: true,
    proxy: {
      // Proxy Brandeis dining requests in dev to avoid CORS.
      // In production, Vercel's /api/dining.js serverless function handles this.
      '/api/dining': {
        target: 'https://www.brandeishospitality.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/dining/, ''),
      },
    },
  },
}))
