import { createSignal, Show } from 'solid-js';
import { MAX_DISPLAY_NAME, type Session } from '../session';

export function Onboarding(props: { session: Session; onCreated?(): void }) {
  const [name, setName] = createSignal('');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await props.session.createIdentity(name());
      props.onCreated?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <main class="page">
      <h1>ToolLoop</h1>
      <p>Keep track of who has borrowed whose tools, with no accounts and no servers.</p>

      <form onSubmit={submit}>
        <label>
          Your name, as friends will see it
          <input
            name="displayName"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
            maxLength={MAX_DISPLAY_NAME}
            autocomplete="given-name"
            required
          />
        </label>

        <div class="notice">
          <strong>Your identity lives only on this device.</strong>
          <p>
            ToolLoop creates a secret key here and never sends it anywhere. Nobody, including us, can recover it. If
            you clear this browser's data or lose this device, the identity is gone.
          </p>
          <p>Backup files are not built yet, so for now treat this as a trial identity.</p>
        </div>

        <Show when={error()}>
          <p class="error" role="alert">
            {error()}
          </p>
        </Show>
        <button type="submit" class="primary" disabled={busy()}>
          Create my identity
        </button>
      </form>
    </main>
  );
}
