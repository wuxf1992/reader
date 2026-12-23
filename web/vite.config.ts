import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { pwa } from './tools/pwa/build.ts';
import { pdfjsAssets } from './tools/pdfjs-assets.ts';

// The build output is consumed three ways:
//   - served directly by the server for the browser/H5 build
//   - precached by the service worker (tools/pwa/build.ts lists every emitted file)
//   - copied into the Android app's assets and served by WebViewAssetLoader from
//     https://appassets.androidplatform.net/ (see WebHost.kt), not from file://
//
// So relative asset URLs (base: './'), a content-hashed entry and one
// content-hashed stylesheet (so a lazily loaded screen never paints unstyled), but
// rarely used screens (the reader, admin pages; app/router/lazy-pages.tsx) are
// split into content-hashed chunks: every host fetches them like any sibling file,
// and the server caches the hashed names forever.
export default defineConfig({
  plugins: [react(), pdfjsAssets(), pwa()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        device: resolve(import.meta.dirname, 'device-player.html'),
      },
      output: {
        manualChunks: (id) => (/\/shared\/i18n\/locales\/en\//.test(id) ? 'locale-en' : undefined),
        entryFileNames: (chunk) =>
          chunk.name === 'device' ? 'assets/device-player-[hash].js' : 'assets/client-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        // Hash the single stylesheet too, so HTML, lazy imports and precache share its URL.
        assetFileNames: (asset) =>
          asset.names?.some((name) => name.endsWith('.css'))
            ? 'assets/index-[hash].css'
            : asset.names?.[0]?.startsWith('pdf.worker')
              ? 'assets/[name]-[hash].js'
              : 'assets/[name][extname]',
      },
    },
    modulePreload: { polyfill: false },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: process.env.READER_SERVER ?? 'http://127.0.0.1:5888',
        changeOrigin: true,
      },
    },
    allowedHosts: true,
  },
  test: {
    environment: 'node',
    setupFiles: ['./test/setup.ts'],
    // The `node:test` files are run by `tsx --test` (see package.json), because
    // they were written for the Node test runner and importing a vitest test
    // file from one process, or vice versa, silently produces "no test suite
    // found". Excluding them here keeps each runner to the files it can actually
    // execute, instead of a green-looking run that quietly skipped half the suite.
    exclude: [
      'test/api.test.ts',
      'test/asset-url.test.ts',
      'test/windowed-toc.test.ts',
      'test/glossary-marks.test.ts',
      'node_modules/**',
    ],
  },
});
