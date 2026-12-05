import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * index.html carries the production Content-Security-Policy. The dev server
 * needs two relaxations that must never ship: inline <style> tags injected by
 * Vite's CSS HMR and the HMR websocket. This plugin applies them in `serve` only.
 */
function devCspRelaxation(): Plugin {
  return {
    name: 'vsm-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:* http://localhost:* http://127.0.0.1:54321");
    },
  };
}

/**
 * Upstream incompatibility (browser dev target only): @sqlite.org/sqlite-wasm
 * >= 3.53 exports `sqlite3Worker1Promiser` already bound to its v2 variant and
 * deletes the global, but @capgo/capacitor-fast-sql's web.js still calls
 * `sqlite3Worker1Promiser.v2(config)`. Patch that single call site to work
 * with either shape. The Android SQLCipher path never loads this file.
 */
function fastSqlWebPromiserFix(): Plugin {
  const needle = 'sqlite3Worker1Promiser.v2(config)';
  return {
    name: 'vsm-fast-sql-web-promiser-fix',
    enforce: 'pre',
    transform(code, id) {
      // `vite dev` serves dependencies with a `?v=<hash>` query; `vite build` does not.
      if (!/@capgo[\\/]capacitor-fast-sql[\\/]dist[\\/]esm[\\/]web\.js(\?.*)?$/.test(id)) return null;
      if (!code.includes(needle)) {
        this.warn('fast-sql web.js changed upstream; promiser patch no longer applies (remove this plugin if fixed)');
        return null;
      }
      return { code: code.replace(needle, '(sqlite3Worker1Promiser.v2 ?? sqlite3Worker1Promiser)(config)'), map: null };
    },
  };
}

const SQLITE_FIXED_ASSETS = new Set(['sqlite3.wasm', 'sqlite3-opfs-async-proxy.js']);

export default defineConfig({
  plugins: [fastSqlWebPromiserFix(), react(), tailwindcss(), devCspRelaxation()],
  server: {
    port: 5173,
    strictPort: true,
    // Cross-origin isolation lets the web dev build persist SQLite in OPFS.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  preview: {
    port: 4173,
    strictPort: true,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  optimizeDeps: {
    // fast-sql must not be pre-bundled: esbuild's dependency optimiser bypasses
    // Vite plugin transforms, so fastSqlWebPromiserFix would never run in `vite dev`
    // and the browser preview would fail with "sqlite3Worker1Promiser.v2 is not a function".
    exclude: ['@sqlite.org/sqlite-wasm', '@capgo/capacitor-fast-sql'],
  },
  build: {
    target: 'es2023',
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        // The SQLite WASM worker (browser dev target) fetches its wasm binary
        // and its OPFS proxy worker relative to itself by fixed names, so
        // exactly those two assets keep their names; everything else is hashed.
        assetFileNames: (info) => {
          const fixed = (info.names ?? []).find((n) => SQLITE_FIXED_ASSETS.has(n));
          return fixed ? `assets/${fixed}` : 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
});
