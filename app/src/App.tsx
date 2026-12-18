import { createSignal, Show } from 'solid-js';
import { Inventory } from './screens/Inventory';
import { Onboarding } from './screens/Onboarding';
import { You } from './screens/You';
import type { Session } from './session';

export function App(props: { session: Session }) {
  const [screen, setScreen] = createSignal<'tools' | 'you'>('tools');

  return (
    <Show when={props.session.profile()} fallback={<Onboarding session={props.session} />}>
      {(profile) => (
        <>
          <header class="bar">
            <span class="brand">ToolLoop</span>
            <nav>
              <button type="button" aria-pressed={screen() === 'tools'} onClick={() => setScreen('tools')}>
                My tools
              </button>
              <button type="button" aria-pressed={screen() === 'you'} onClick={() => setScreen('you')}>
                You
              </button>
            </nav>
          </header>
          <main class="page">
            <Show when={screen() === 'tools'} fallback={<You session={props.session} profile={profile()} />}>
              <Inventory session={props.session} />
            </Show>
          </main>
        </>
      )}
    </Show>
  );
}
