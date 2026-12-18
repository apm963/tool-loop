import { checkPersistence, IndexedDbStore, requestPersistence } from '@toolloop/storage';
import { render } from 'solid-js/web';
import { App } from './App';
import { openSession } from './session';
import './styles.css';

const root = document.getElementById('root')!;

try {
  const session = await openSession(new IndexedDbStore(), {
    now: () => Date.now(),
    checkPersistence,
    requestPersistence,
  });
  render(() => <App session={session} />, root);
} catch (error) {
  // Typically private browsing with IndexedDB disabled. Without storage there is nothing useful to show.
  console.error(error);
  render(
    () => (
      <main class="page">
        <h1>ToolLoop can't start</h1>
        <p>This browser would not open local storage, which ToolLoop needs to keep your identity and tools.</p>
        <p>If you are in a private window, try a normal one.</p>
      </main>
    ),
    root,
  );
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./sw.js');
}
