import { createSignal, Show } from 'solid-js';
import { MAX_DISPLAY_NAME, type Session } from '../session';
import { About } from '../ui/About';
import { More } from '../ui/More';

export function Onboarding(props: { session: Session; onCreated?(): void }) {
  const [restoring, setRestoring] = createSignal(false);
  const [name, setName] = createSignal('');
  // Both recommended, so ticked to begin with; each is still the user's decision to make.
  const [liveSync, setLiveSync] = createSignal(true);
  const [notifications, setNotifications] = createSignal(true);
  const [passphrase, setPassphrase] = createSignal('');
  const [file, setFile] = createSignal<File>();
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const canNotify = () => props.session.notifications().available && props.session.notifications().supported;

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
      await props.session.createIdentity(name(), { notifications: canNotify() && notifications() });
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
      <p>Track who has borrowed whose tools. No accounts.</p>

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
            <p class="muted">Moving from another device? Erase ToolLoop there afterwards.</p>
            <More label="Why?">
              <p>
                Two devices acting as the same person will create conflicting records. After restoring here, open
                ToolLoop on the old device and use “Erase this device” under “You”.
              </p>
            </More>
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
            <div class="choice">
              <label class="check">
                <input
                  type="checkbox"
                  name="liveSync"
                  checked={liveSync()}
                  onChange={(e) => setLiveSync(e.currentTarget.checked)}
                />
                <span>
                  Sync with friends automatically <span class="optional">recommended</span>
                </span>
              </label>
              <More>
                <p>
                  When you and a friend are both online, your apps update each other with no codes to scan. To find
                  each other they use public relay servers, which can see your internet address but nothing you share.
                  Untick this to stay strictly offline and swap codes instead. You can change it later under “You”.
                </p>
              </More>
            </div>
          </Show>

          <Show when={canNotify()}>
            <div class="choice">
              <label class="check">
                <input
                  type="checkbox"
                  name="notifications"
                  checked={notifications()}
                  onChange={(e) => setNotifications(e.currentTarget.checked)}
                />
                <span>
                  Notify me about handovers and requests <span class="optional">recommended</span>
                </span>
              </label>
              <More>
                <p>
                  You will hear when someone hands you a tool, accepts one from you, or asks to borrow one, even with
                  ToolLoop closed. Your browser will ask for permission next. Your circle members' apps are given an
                  address for this device, and what they send passes, encrypted, through a relay at{' '}
                  {props.session.relayHost} and your browser maker's notification service. Neither can read it. Both
                  can see that this device received something, and when. You can change this later under “You”.
                </p>
              </More>
            </div>
          </Show>

          <div class="notice">
            <strong>Your identity lives only on this device.</strong> Make a backup once you are set up.
            <More>
              <p>
                ToolLoop creates a secret key here and never sends it anywhere. Nobody, including us, can recover it.
                If you clear this browser's data or lose this device, the identity is gone unless you have made a
                backup file, which you can do under “You”.
              </p>
            </More>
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
