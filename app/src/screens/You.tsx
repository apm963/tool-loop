import { MIN_PASSPHRASE, type Persistence } from '@toolloop/storage';
import { createSignal, Show } from 'solid-js';
import { MAX_REMINDER_DAYS, type Person, type Session } from '../session';
import { About } from '../ui/About';
import { saveFile } from '../ui/files';
import { formatDate } from '../ui/format';
import { More } from '../ui/More';

const PERSISTENCE: Record<Persistence, string> = {
  persistent: 'This browser has agreed not to clear ToolLoop\'s data on its own.',
  'best-effort':
    'This browser may clear ToolLoop\'s data if the device runs low on space or the app goes unused for a long time. Installing ToolLoop to your home screen makes that less likely.',
  unsupported: 'This browser gives no guarantee about keeping ToolLoop\'s data.',
};

const ERASE_WORD = 'ERASE';

/**
 * Settings. Each section is a heading, one sentence and a control; anything
 * longer sits behind "Learn more", so the page can be taken in at a glance.
 */
export function You(props: { session: Session; profile: Person }) {
  const [passphrase, setPassphrase] = createSignal('');
  const [again, setAgain] = createSignal('');
  const [confirmErase, setConfirmErase] = createSignal('');
  const [note, setNote] = createSignal('');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [notifying, setNotifying] = createSignal(false);
  const [notifyError, setNotifyError] = createSignal('');

  const backup = async (event: SubmitEvent) => {
    event.preventDefault();
    setError('');
    setNote('');
    if (passphrase() !== again()) return setError('The two passphrases do not match.');
    setBusy(true);
    try {
      const file = await props.session.backup(passphrase());
      const day = new Date().toISOString().slice(0, 10);
      const outcome = await saveFile(file, `toolloop-backup-${day}.toolloop-backup`, 'application/octet-stream');
      setNote(outcome === 'cancelled' ? 'Backup made but not saved. Try again.' : 'Backup saved. Keep the file and the passphrase somewhere safe, separately.');
      setPassphrase('');
      setAgain('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };

  return (
    <>
      <h1>{props.profile.name}</h1>

      <section>
        <h2>Your fingerprint</h2>
        <p class="fingerprint">{props.profile.fingerprint}</p>
        <More label="What is this?">
          <p>A short code for your identity. Friends can compare it with you to be sure they have the real you.</p>
        </More>
      </section>

      <Show when={props.session.notifications().available}>
        <section>
          <h2>Notifications</h2>
          <Show
            when={props.session.notifications().supported}
            fallback={<p>Not available in this browser. On an iPhone or iPad, add ToolLoop to your Home Screen first.</p>}
          >
            <label class="check">
              <input
                type="checkbox"
                name="notifications"
                checked={props.session.notifications().enabled}
                disabled={notifying()}
                onChange={(e) => {
                  const box = e.currentTarget;
                  setNotifying(true);
                  setNotifyError('');
                  void props.session
                    .setNotifications(box.checked)
                    .catch((failure: unknown) => {
                      setNotifyError(failure instanceof Error ? failure.message : String(failure));
                      box.checked = props.session.notifications().enabled;
                    })
                    .finally(() => setNotifying(false));
                }}
              />
              <span>Notify me about handovers and requests</span>
            </label>
            <Show when={notifyError()}>
              <p class="error" role="alert">
                {notifyError()}
              </p>
            </Show>
          </Show>
          <More>
            <p>
              You hear when someone hands you a tool, accepts one from you, or asks to borrow one, even with ToolLoop
              closed. Your circle members' apps are given an address for this device, and what they send passes,
              encrypted, through a relay at {props.session.relayHost} and your browser maker's notification service.
              Neither can read it. Both can see that this device received something, and when.
            </p>
            <p>
              On an iPhone or iPad this only works once ToolLoop has been added to your Home Screen and opened from
              there.
            </p>
          </More>
        </section>
      </Show>

      <Show when={props.session.live().available}>
        <section>
          <h2>Live sync</h2>
          <label class="check">
            <input
              type="checkbox"
              name="liveSync"
              checked={props.session.live().enabled}
              onChange={(e) => void props.session.setLive(e.currentTarget.checked)}
            />
            <span>Sync with friends automatically</span>
          </label>
          <More>
            <p>
              When on, ToolLoop uses public relay servers to find your circle members' devices, then connects to them
              directly. The relays cannot read anything you share, but they and your circle members' devices can see
              your internet address. It will not connect on every network; scanning codes always works.
            </p>
          </More>
        </section>
      </Show>

      <section>
        <h2>Backup</h2>
        <p>
          <Show when={props.session.backupStatus().last} fallback={<strong>You have never made a backup.</strong>}>
            {(at) => (
              <>
                Last backup: {formatDate(at())}.{' '}
                {props.session.backupStatus().changed ? 'Things have changed since.' : 'Nothing has changed since.'}
              </>
            )}
          </Show>
        </p>
        <form onSubmit={backup}>
          <label>
            Passphrase <span class="optional">at least {MIN_PASSPHRASE} characters</span>
            <input
              type="password"
              name="backupPassphrase"
              value={passphrase()}
              onInput={(e) => setPassphrase(e.currentTarget.value)}
              minLength={MIN_PASSPHRASE}
              autocomplete="new-password"
              required
            />
          </label>
          <label>
            Passphrase again
            <input
              type="password"
              name="backupPassphraseAgain"
              value={again()}
              onInput={(e) => setAgain(e.currentTarget.value)}
              autocomplete="new-password"
              required
            />
          </label>
          <p class="muted">Nobody can reset this passphrase.</p>
          <Show when={error()}>
            <p class="error" role="alert">
              {error()}
            </p>
          </Show>
          <Show when={note()}>
            <p role="status">{note()}</p>
          </Show>
          <div class="actions">
            <button type="submit" class="primary" disabled={busy()}>
              {busy() ? 'Encrypting…' : 'Make a backup file'}
            </button>
          </div>
        </form>
        <label>
          Remind me after this many days
          <input
            type="number"
            name="backupReminderDays"
            min="1"
            max={MAX_REMINDER_DAYS}
            inputMode="numeric"
            value={props.session.backupStatus().reminderDays}
            onChange={(e) => {
              const days = e.currentTarget.valueAsNumber;
              if (Number.isFinite(days)) void props.session.setBackupReminderDays(days);
            }}
          />
        </label>
        <More>
          <p>
            A backup file holds your identity, your circles, your records and your tool photos, locked with the
            passphrase. It is the only way to recover from a lost device, and how you move to a new one. Anyone who has
            both the file and the passphrase can act as you.
          </p>
          <p>You are only reminded if something has changed since your last backup.</p>
          <p>
            <strong>Moving to a new phone:</strong> make a backup here, open ToolLoop on the new phone and choose “I
            have a backup file”, then erase this one. Do not keep using both: two devices acting as you will create
            conflicting records.
          </p>
        </More>
      </section>

      <section>
        <h2>Storage</h2>
        <p>Your data is kept only on this device.</p>
        <Show when={props.session.skippedEvents > 0}>
          <p class="error" role="alert">
            {props.session.skippedEvents} stored record(s) failed verification when ToolLoop started and were ignored.
            The storage on this device may be damaged.
          </p>
        </Show>
        <More>
          <p>{PERSISTENCE[props.session.persistence()]}</p>
        </More>
      </section>

      <section>
        <h2>About ToolLoop</h2>
        <About relayHost={props.session.relayHost} />
        <Show when={window.__toolloop}>
          {(crash) => (
            <>
              <div class="actions">
                <button type="button" onClick={() => crash().showReport()}>
                  Show error report
                </button>
              </div>
              <Show when={crash().lastReport()}>
                {(last) => (
                  <More label="Last crash">
                    <p>What the app recorded the last time it failed to start or stopped working.</p>
                    <pre class="report">{last()}</pre>
                  </More>
                )}
              </Show>
            </>
          )}
        </Show>
      </section>

      <section>
        <h2>Erase this device</h2>
        <p>Removes everything from this device. It cannot be undone.</p>
        <More>
          <p>
            Your identity, circles and records are deleted from this device. Without a backup file they cannot be
            recovered. Nothing is removed from your friends' devices.
          </p>
        </More>
        <label>
          Type {ERASE_WORD} to confirm
          <input name="eraseConfirm" value={confirmErase()} onInput={(e) => setConfirmErase(e.currentTarget.value)} autocomplete="off" />
        </label>
        <div class="actions">
          <button
            type="button"
            class="danger"
            disabled={confirmErase() !== ERASE_WORD}
            onClick={() => void props.session.erase()}
          >
            Erase everything
          </button>
        </div>
      </section>
    </>
  );
}
