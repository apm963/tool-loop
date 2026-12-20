import { checkPersistence, IndexedDbStore, requestPersistence } from '@toolloop/storage';
import { fromLink, joinTrystero, webPushGateway } from '@toolloop/transport';
import { render } from 'solid-js/web';
import { App } from './App';
import { openSession } from './session';
import './styles.css';

const root = document.getElementById('root')!;
const relayUrl: string | undefined = import.meta.env.VITE_PUSH_RELAY_URL || undefined;

// A link someone sent carries its message after the '#'. Take it, then clear
// it from the address bar so a reload or a shared screenshot does not repeat it.
const initialMessage = fromLink(location.hash) ?? undefined;
if (initialMessage) history.replaceState(null, '', location.pathname + location.search);

try {
  const session = await openSession(new IndexedDbStore(), {
    // Tells the crash screen how far starting up got, should it stop.
    stage: (name) => window.__toolloop?.at(name),
    now: () => Date.now(),
    checkPersistence,
    requestPersistence,
    restart: () => location.reload(),
    // Needs WebRTC. Without it the setting is simply not offered.
    ...('RTCPeerConnection' in globalThis ? { joinLive: joinTrystero } : {}),
    // Set at build time. Without it this is the purely peer-to-peer app, with no notifications.
    ...(relayUrl ? { push: webPushGateway(relayUrl), relayHost: new URL(relayUrl).host } : {}),
    // Set at build time too. The reader and its models are fetched only when first used.
    ...(import.meta.env.VITE_LABEL_READER
      ? { readLabel: async (photo, onProgress) => (await import('./label')).readLabel(photo, onProgress) }
      : {}),
  });
  window.__toolloop?.at('Drawing the first screen');
  render(() => <App session={session} {...(initialMessage ? { initialMessage } : {})} />, root);
  window.__toolloop?.ready();
} catch (error) {
  // Typically private browsing with IndexedDB disabled. Without storage there is nothing useful to show.
  console.error(error);
  window.__toolloop?.note(error);
  render(
    () => (
      <main class="page">
        <h1>ToolLoop can't start</h1>
        <p>This browser would not open local storage, which ToolLoop needs to keep your identity and tools.</p>
        <p>If you are in a private window, try a normal one. If the app has just updated, close it fully and open it again.</p>
        <div class="actions">
          <button type="button" onClick={() => window.__toolloop?.showReport()}>
            Show error
          </button>
          <button type="button" class="primary" onClick={() => location.reload()}>
            Try again
          </button>
        </div>
      </main>
    ),
    root,
  );
  window.__toolloop?.ready();
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./sw.js');
}
