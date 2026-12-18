import type { Persistence } from '@toolloop/storage';
import { Show } from 'solid-js';
import type { Profile, Session } from '../session';

const PERSISTENCE: Record<Persistence, string> = {
  persistent: 'This browser has agreed not to clear ToolLoop\'s data on its own.',
  'best-effort':
    'This browser may clear ToolLoop\'s data if the device runs low on space or the app goes unused for a long time. Installing ToolLoop to your home screen makes that less likely.',
  unsupported: 'This browser gives no guarantee about keeping ToolLoop\'s data.',
};

export function You(props: { session: Session; profile: Profile }) {
  return (
    <>
      <h1>{props.profile.displayName}</h1>

      <section>
        <h2>Your fingerprint</h2>
        <p class="fingerprint">{props.profile.fingerprint}</p>
        <p>A short code for your identity. Later, friends can compare it with you to be sure they have the real you.</p>
      </section>

      <section>
        <h2>Where your data lives</h2>
        <p>Only on this device. {PERSISTENCE[props.session.persistence()]}</p>
        <div class="notice">
          <strong>There is no backup yet.</strong>
          <p>
            Clearing this browser's data, or losing this device, permanently loses your identity. Encrypted backup
            files are planned.
          </p>
        </div>
        <Show when={props.session.skippedEvents > 0}>
          <p class="error" role="alert">
            {props.session.skippedEvents} stored record(s) failed verification when ToolLoop started and were ignored.
            The storage on this device may be damaged.
          </p>
        </Show>
      </section>
    </>
  );
}
