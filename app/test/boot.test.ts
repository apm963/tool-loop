import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import source from '../public/boot.js?raw';

/** Runs the crash screen's script against a fresh page, as loading the app does. */
function boot() {
  document.head.innerHTML = '<meta name="toolloop-version" content="abc1234 (2026-12-19)">';
  document.body.innerHTML = '<div id="root"></div>';
  // The script listens on the window for good. Between tests, what it added is taken off again.
  const add = window.addEventListener.bind(window);
  window.addEventListener = ((type: string, listener: EventListener, options?: boolean) => {
    listening.push([type, listener, options]);
    add(type, listener, options);
  }) as typeof window.addEventListener;
  new Function(source)();
  window.addEventListener = add;
  return window.__toolloop!;
}
const listening: [string, EventListener, boolean | undefined][] = [];

const overlay = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)!;
const details = () => overlay()!.querySelector('pre')!;
const fail = (message: string) => window.dispatchEvent(new ErrorEvent('error', { message, error: new Error(message) }));

describe('the crash screen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    window.__toolloop?.ready(); // stops the watchdog
    for (const [type, listener, options] of listening.splice(0)) window.removeEventListener(type, listener, options);
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('says nothing while the app starts and runs normally', () => {
    const app = boot();
    app.at('Opening storage');
    document.getElementById('root')!.innerHTML = '<main>app</main>';
    app.ready();
    vi.advanceTimersByTime(60_000);
    expect(overlay()).toBeNull();
  });

  it('replaces a blank screen with an apology when the app fails while starting, details one tap away', async () => {
    const app = boot();
    app.at('Opening storage');
    fail('database upgrade blocked');
    expect(overlay()?.textContent).toContain('ToolLoop ran into a problem');
    expect(overlay()?.textContent).toContain('Nothing has been deleted');
    expect(details().style.display).toBe('none');

    button('Show error').click();
    expect(details().style.display).toBe('block');
    expect(button('Hide error').getAttribute('aria-expanded')).toBe('true');
    const text = details().textContent!;
    expect(text).toContain('ToolLoop abc1234 (2026-12-19)');
    expect(text).toContain('Stage: Opening storage (not started)');
    expect(text).toContain('database upgrade blocked');
    expect(text).toMatch(/at .*\n/); // a stack trace
    button('Hide error').click();
    expect(details().style.display).toBe('none');

    // Kept for after the reload.
    await vi.waitFor(() => expect(app.lastReport()).toContain('database upgrade blocked'));
  });

  it('catches a rejected promise and a script that would not load, and lists every error', () => {
    boot();
    const rejection = new Event('unhandledrejection') as Event & { reason?: unknown };
    rejection.reason = new Error('storage refused');
    window.dispatchEvent(rejection);
    const script = document.createElement('script');
    script.src = 'https://toolloop.example/assets/index-abc.js';
    document.body.appendChild(script);
    script.dispatchEvent(new Event('error'));
    expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
    expect(details().textContent).toContain('storage refused');
    expect(details().textContent).toContain('Could not load https://toolloop.example/assets/index-abc.js');
  });

  it('speaks up if starting takes far too long, saying where it had got to, and steps aside if the app then starts', () => {
    const app = boot();
    app.at('Checking notifications');
    vi.advanceTimersByTime(14_000);
    expect(overlay()).toBeNull();
    vi.advanceTimersByTime(2_000);
    expect(overlay()?.textContent).toContain('taking too long to start');
    expect(details().textContent).toContain('Stage: Checking notifications (not started)');
    app.ready();
    expect(overlay()).toBeNull();
  });

  it('does not take the screen away for an error in the background once the app is up, but keeps it for the report', () => {
    const app = boot();
    document.getElementById('root')!.innerHTML = '<main>app</main>';
    app.ready();
    fail('live sync hiccup');
    expect(overlay()).toBeNull();
    app.showReport();
    expect(overlay()?.textContent).toContain('Error report');
    expect(details().style.display).toBe('block');
    expect(details().textContent).toContain('live sync hiccup');
    expect(details().textContent).toContain('while: Running');
    button('Close').click();
    expect(overlay()).toBeNull();
  });

  it('does take over if an error leaves the screen empty', () => {
    const app = boot();
    document.getElementById('root')!.innerHTML = '<main>app</main>';
    app.ready();
    document.getElementById('root')!.innerHTML = '';
    fail('render failed');
    expect(overlay()?.textContent).toContain('ToolLoop ran into a problem');
  });

  it('leaves out the part of the address that can carry a message', () => {
    history.replaceState(null, '', '/app/#secret-payload');
    boot();
    fail('boom');
    expect(details().textContent).toContain('/app/');
    expect(details().textContent).not.toContain('secret-payload');
    history.replaceState(null, '', '/');
  });

  it('records an error the app explained itself, without covering that explanation', () => {
    const app = boot();
    app.note(new Error('private window'));
    expect(overlay()).toBeNull();
    app.showReport();
    expect(details().textContent).toContain('private window');
  });

  it('offers to reload, and to fetch the app afresh without touching what the user has stored', async () => {
    boot();
    const unregister = vi.fn(async () => true);
    const deleted: string[] = [];
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: async () => [{ unregister }] } });
    vi.stubGlobal('caches', { keys: async () => ['toolloop-1', 'label-reader-1'], delete: async (k: string) => deleted.push(k) });
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
    localStorage.setItem('mine', 'kept');
    fail('boom');
    button('Try again').click();
    expect(reload).toHaveBeenCalledTimes(1);
    button('Repair the app and reload').click();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect(unregister).toHaveBeenCalled();
    expect(deleted).toEqual(['toolloop-1', 'label-reader-1']);
    expect(localStorage.getItem('mine')).toBe('kept');
    vi.unstubAllGlobals();
  });
});
