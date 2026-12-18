import { MemoryStore } from '@toolloop/storage';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { openSession } from '../src/session';

let dispose: (() => void) | undefined;

async function mount(store = new MemoryStore()) {
  dispose?.();
  document.body.innerHTML = '';
  const session = await openSession(store, {
    now: () => 1_700_000_000_000,
    checkPersistence: async () => 'best-effort',
    requestPersistence: async () => 'best-effort',
  });
  dispose = render(() => <App session={session} />, document.body);
  return store;
}

const text = () => document.body.textContent ?? '';

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  );
  if (!found) throw new Error(`no button "${label}" in: ${text()}`);
  return found;
}

function field<T extends HTMLElement = HTMLInputElement>(name: string): T {
  const found = document.querySelector<T>(`[name="${name}"]`);
  if (!found) throw new Error(`no field "${name}"`);
  return found;
}

function type(name: string, value: string) {
  const input = field<HTMLInputElement | HTMLTextAreaElement>(name);
  input.value = value;
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

function choose(name: string, value: string) {
  const select = field<HTMLSelectElement>(name);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function submit() {
  document.querySelector('form')!.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
}

afterEach(() => {
  dispose?.();
  dispose = undefined;
});

describe('app', () => {
  it('walks from first launch to an inventory that survives a restart', async () => {
    const store = await mount();

    // First launch: onboarding, with the no-recovery warning up front.
    expect(text()).toContain('Your identity lives only on this device');
    type('displayName', 'Adam');
    submit();
    await vi.waitFor(() => expect(text()).toContain('Nothing here yet'));

    // Add a tool.
    button('Add tool').click();
    type('name', 'Cordless drill');
    type('category', 'Power tools');
    type('notes', 'Two batteries');
    submit();
    await vi.waitFor(() => expect(text()).toContain('Cordless drill'));
    expect(text()).toContain('Power tools');
    expect(text()).toContain('Two batteries');
    expect(text()).toContain('At home');
    expect(text()).not.toContain('Not lending right now');

    // Edit it: rename and pause lending.
    button('Edit Cordless drill').click();
    expect(field('name').value).toBe('Cordless drill');
    expect(field<HTMLSelectElement>('listing').value).toBe('listed');
    type('name', 'Cordless drill (18V)');
    choose('listing', 'paused');
    submit();
    await vi.waitFor(() => expect(text()).toContain('Cordless drill (18V)'));
    expect(text()).toContain('Not lending right now');
    expect(document.querySelectorAll('.tool')).toHaveLength(1);

    // Profile screen.
    button('You').click();
    expect(text()).toContain('Adam');
    expect(text()).toMatch(/[0-9a-f]{4}(-[0-9a-f]{4}){3}/);
    expect(text()).toContain('There is no backup yet');

    // Restart against the same storage: straight to the inventory, edits intact.
    await mount(store);
    expect(text()).not.toContain('Create my identity');
    expect(text()).toContain('Cordless drill (18V)');
    expect(text()).toContain('Not lending right now');
    button('Edit Cordless drill (18V)').click();
    expect(field<HTMLSelectElement>('listing').value).toBe('paused');
  });

  it('keeps the user on the form when the name is blank', async () => {
    await mount();
    type('displayName', '   ');
    submit();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/name/));
    expect(text()).toContain('Create my identity');
  });

  it('cancels adding a tool without creating one', async () => {
    await mount();
    type('displayName', 'Adam');
    submit();
    await vi.waitFor(() => button('Add tool'));
    button('Add tool').click();
    type('name', 'Saw');
    button('Cancel').click();
    expect(text()).toContain('Nothing here yet');
  });
});
