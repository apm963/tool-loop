import { createSignal, Show } from 'solid-js';
import { MAX_DISPLAY_NAME, type Session } from '../session';
import { About } from '../ui/About';

export function Onboarding(props: { session: Session; onCreated?(): void }) {
  const [restoring, setRestoring] = createSignal(false);
  const [name, setName] = createSignal('');
  // Recommended, so ticked to begin with; it is still the user's decision to make.
  const [liveSync, setLiveSync] = createSignal(true);
  const [passphrase, setPassphrase] = createSignal('');
  const [file, setFile] = createSignal<File>();
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const run = async (event: SubmitEvent, action: () => Promise<void>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const create = (event: SubmitEvent) =>
    run(event, async () => {
      await props.session.createIdentity(name());
      if (props.session.live().available) await props.session.setLive(liveSync());
      props.onCreated?.();
    });

  const restore = (event: SubmitEvent) =>
    run(event, async () => {
      const chosen = file();
      if (!chosen) throw new Error('Choose your backup file.');
      await props.session.restore(new Uint8Array(await chosen.arrayBuffer()), passphrase());
    });

  return (
    <main class="page">
      <h1>ToolLoop</h1>
      <p>
        Keep track of who has borrowed whose tools, with no accounts
        {props.session.relayHost ? '. Everything is kept on your own devices.' : ' and no servers.'}
      </p>

      <Show
        when={!restoring()}
        fallback={
          <form onSubmit={restore}>
            <label>
              Backup file
              <input type="file" name="backupFile" onChange={(e) => setFile(e.currentTarget.files?.[0])} required />
            </label>
            <label>
              Passphrase
              <input
                type="password"
                name="passphrase"
                value={passphrase()}
                onInput={(e) => setPassphrase(e.currentTarget.value)}
                autocomplete="current-password"
                required
              />
            </label>
            <div class="notice">
              <strong>Moving from another device?</strong>
              <p>
                After restoring here, erase ToolLoop on the old device. Two devices acting as the same person will
                create conflicting records.
              </p>
            </div>
            <Show when={error()}>
              <p class="error" role="alert">
                {error()}
              </p>
            </Show>
            <div class="actions">
              <button type="button" onClick={() => setRestoring(false)} disabled={busy()}>
                Back
              </button>
              <button type="submit" class="primary" disabled={busy()}>
                {busy() ? 'Unlocking…' : 'Restore'}
              </button>
            </div>
          </form>
        }
      >
        <form onSubmit={create}>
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

          <Show when={props.session.live().available}>
            <label class="check">
              <input
                type="checkbox"
                name="liveSync"
                checked={liveSync()}
                onChange={(e) => setLiveSync(e.currentTarget.checked)}
              />
              <span>
                Keep in step with friends automatically <span class="optional">recommended</span>
              </span>
            </label>
            <p class="muted">
              When you and a friend are both online, your apps update each other with no codes to scan. To find each
              other they use public relay servers, which can see your internet address but nothing you share. Untick
              this to stay strictly offline and swap codes instead. You can change it later under “You”.
            </p>
          </Show>

          <div class="notice">
            <strong>Your identity lives only on this device.</strong>
            <p>
              ToolLoop creates a secret key here and never sends it anywhere. Nobody, including us, can recover it. If
              you clear this browser's data or lose this device, the identity is gone unless you have made a backup
              file.
            </p>
          </div>

          <Show when={error()}>
            <p class="error" role="alert">
              {error()}
            </p>
          </Show>
          <button type="submit" class="primary" disabled={busy()}>
            Create my identity
          </button>
          <button type="button" onClick={() => setRestoring(true)}>
            I have a backup file
          </button>
        </form>
      </Show>
      <About brief relayHost={props.session.relayHost} />
    </main>
  );
}
