import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, type Plugin } from 'vite';

/**
 * Very large files are optional extras loaded on demand (the HEIC photo
 * decoder, the label reader's runtime). Fetching them for everyone at install would cost megabytes most
 * people never use.
 */
const MAX_PRECACHED_CHUNK_BYTES = 1024 * 1024;

/**
 * Builds `sw.js` from `src/sw.ts` once the app itself has been built, telling
 * it which files to cache. A separate build, because a service worker must be
 * one self-contained script at a fixed address, not a hashed module chunk.
 *
 * Hand-written instead of using Workbox: the whole caching policy is "cache
 * these files, serve them, replace them all when any of them changes".
 */
export function serviceWorker(): Plugin {
  let root = '';
  let outDir = '';
  let publicDir = '';
  let files: string[] = [];
  let version = '';

  return {
    name: 'toolloop-service-worker',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
      publicDir = config.publicDir;
    },
    generateBundle(_options, bundle) {
      const hash = createHash('sha256');
      files = ['./'];
      for (const [name, item] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        const size = item.type === 'chunk' ? item.code.length : item.source.length;
        if (size > MAX_PRECACHED_CHUNK_BYTES) continue;
        files.push(name);
        hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
      }
      for (const name of readdirSync(publicDir).sort()) {
        files.push(name);
        hash.update(name).update(readFileSync(join(publicDir, name)));
      }
      version = hash.digest('hex').slice(0, 16);
    },
    async closeBundle() {
      await build({
        root,
        configFile: false,
        publicDir: false,
        logLevel: 'warn',
        define: { __PRECACHE__: JSON.stringify(files), __CACHE_VERSION__: JSON.stringify(version) },
        build: {
          outDir,
          emptyOutDir: false,
          target: 'es2022',
          lib: { entry: resolve(root, 'src/sw.ts'), formats: ['iife'], name: 'toolloopServiceWorker', fileName: () => 'sw.js' },
        },
      });
    },
  };
}
