/// <reference lib="webworker" />
// The service worker. Two jobs:
//
// 1. Offline: cache every built file at install and serve the app from that
//    cache, replacing the whole cache when any file changes.
// 2. Notifications: when a push arrives while the app is closed, keep the
//    message for the app and show a notification worded from its contents.
//
// Built separately from the app (see build/service-worker.ts), which supplies
// the two constants below.
import { IndexedDbStore } from '@toolloop/storage';
// Only the text encoding, not the whole transport package, which is written for pages, not workers.
import { decodePush } from '@toolloop/transport/push-text';
import { receivePush } from './notices';

declare const self: ServiceWorkerGlobalScope;
/** Every file of this build, relative to the app's address. */
declare const __PRECACHE__: string[];
/** Changes whenever any of those files does. */
declare const __CACHE_VERSION__: string;

const PREFIX = 'toolloop-';
const CACHE = PREFIX + __CACHE_VERSION__;
/**
 * Large optional files (the label reader's models and its WebAssembly runtime)
 * are not fetched at install. They are kept the first time they are used, in a
 * cache of their own that outlives app updates, since they change far less often.
 */
const EXTRAS = 'label-reader-1';
const isExtra = (url: URL) => /\/ocr\/|\.wasm$/.test(url.pathname);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(__PRECACHE__))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (isExtra(url)) {
    event.respondWith(
      caches.open(EXTRAS).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) void cache.put(request, response.clone());
        return response;
      }),
    );
    return;
  }
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(request, { ignoreSearch: true });
      if (hit) return hit;
      if (request.mode === 'navigate') return (await cache.match('./')) ?? fetch(request);
      return fetch(request);
    }),
  );
});

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      // Messages travel as base64 text: see MAX_PUSH_BYTES for why.
      const data = decodePush(event.data?.text());
      const notice = await receivePush(new IndexedDbStore(), data).catch((error: unknown) => {
        // A notification must be shown regardless; leave a trace for whoever inspects the worker.
        console.error('ToolLoop could not read a push message:', error);
        return {
        title: 'ToolLoop',
        body: 'Something new from one of your circles. Open ToolLoop to see it.',
        tag: 'toolloop',
        };
      });
      await self.registration.showNotification(notice.title, { body: notice.body, tag: notice.tag, icon: './icon-192.png' });
      // If the app happens to be open, tell it there is something in the inbox.
      for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'toolloop-inbox' });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => 'focus' in client);
      if (open) await open.focus();
      else await self.clients.openWindow(self.registration.scope);
    })(),
  );
});
