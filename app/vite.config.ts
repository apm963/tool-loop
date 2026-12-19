/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { LIVE_RELAYS } from '../transport/src/relays.ts';
import { serviceWorker } from './build/service-worker.ts';

/**
 * The private key lives in this origin's storage, so any injected script could
 * steal it. Allow nothing but our own files: no inline script or style, and
 * no outbound requests except to the named live-sync relays, which are only
 * contacted if the user turns live sync on.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  `connect-src 'self' ${LIVE_RELAYS.join(' ')}`,
  // blob: is for the HEIC photo decoder, which runs itself in a worker built from
  // its own source. Starting a worker already takes running script, and the worker
  // inherits this policy, so this opens nothing to someone who can only inject markup.
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Build only: Vite's dev server relies on inline scripts and styles for hot reload. */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'toolloop-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
    ],
  };
}

export default defineConfig(({ mode }) => ({
  // Relative URLs, so the build works from a GitHub Pages sub-path without configuration.
  base: './',
  plugins: [solid(), ...(mode === 'test' ? [] : [contentSecurityPolicy(), serviceWorker()])],
  build: { target: 'es2022' },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
  },
}));
