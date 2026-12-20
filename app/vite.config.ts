/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { LIVE_RELAYS } from '../transport/src/relays.ts';
import { labelReaderModels } from './build/label-reader.ts';
import { serviceWorker } from './build/service-worker.ts';

/**
 * The private key lives in this origin's storage, so any injected script could
 * steal it. Allow nothing but our own files: no inline script or style, and
 * no outbound requests except to the named live-sync relays, which are only
 * contacted if the user turns live sync on.
 */
const csp = (relayOrigin: string | null, labelReader: boolean) => [
  "default-src 'self'",
  // The label reader's models run as WebAssembly, which needs saying so. It lets the
  // app's own scripts compile WebAssembly; it does not let anything else in.
  `script-src 'self'${labelReader ? " 'wasm-unsafe-eval'" : ''}`,
  "style-src 'self'",
  "img-src 'self' data: blob:",
  // The notification relay appears only in builds configured with one.
  `connect-src 'self' ${[...LIVE_RELAYS, ...(relayOrigin ? [relayOrigin] : [])].join(' ')}`,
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
function contentSecurityPolicy(relayOrigin: string | null, labelReader: boolean): Plugin {
  return {
    name: 'toolloop-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp(relayOrigin, labelReader) }, injectTo: 'head-prepend' },
      // For the crash screen (public/boot.js), which cannot read anything compiled into the app.
      { tag: 'meta', attrs: { name: 'toolloop-version', content: appVersion() }, injectTo: 'head' },
    ],
  };
}

/** Identifies a build, so two people comparing notes can tell whether they run the same one. */
function appVersion(): string {
  try {
    const run = (command: string) => execSync(command, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return `${run('git rev-parse --short HEAD')} (${run('git log -1 --format=%cs')})`;
  } catch {
    return 'unknown';
  }
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const relayUrl = env.VITE_PUSH_RELAY_URL;
  const labelReader = Boolean(env.VITE_LABEL_READER);
  const relayOrigin = relayUrl ? new URL(relayUrl).origin : null;
  return {
    define: { __APP_VERSION__: JSON.stringify(command === 'build' ? appVersion() : 'dev') },
    // Relative URLs, so the build works from a GitHub Pages sub-path without configuration.
    base: './',
    plugins: [
      solid(),
      ...(mode === 'test' ? [] : [contentSecurityPolicy(relayOrigin, labelReader), serviceWorker()]),
      ...(labelReader && mode !== 'test' ? [labelReaderModels()] : []),
    ],
    build: { target: 'es2022' },
    worker: { format: 'es' as const },
    // The build of ONNX Runtime without its GPU back ends, which the reader does not use and which double its size.
    resolve: { alias: { 'onnxruntime-web': 'onnxruntime-web/wasm' } },
    test: {
      environment: 'jsdom',
      include: ['test/**/*.test.{ts,tsx}'],
    },
  };
});
