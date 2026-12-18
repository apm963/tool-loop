import type { CircleId } from '@toolloop/core';
import { createSignal, For, Show } from 'solid-js';
import { MAX_DISPLAY_NAME, type Session } from '../session';
import { Share } from '../ui/Share';

type Sharing = { circle: CircleId; kind: 'invite' | 'sync'; message: Uint8Array };

export function Circles(props: { session: Session; onScan(): void }) {
  const [name, setName] = createSignal('');
  const [creating, setCreating] = createSignal(false);
  const [sharing, setSharing] = createSignal<Sharing | null>(null);
  const [error, setError] = createSignal('');

  const create = async (event: SubmitEvent) => {
    event.preventDefault();
    setError('');
    try {
      await props.session.createCircle(name());
      setName('');
      setCreating(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const share = (circle: CircleId, kind: Sharing['kind']) => {
    setError('');
    try {
      const message = kind === 'invite' ? props.session.inviteMessage(circle) : props.session.syncMessage(circle);
      setSharing({ circle, kind, message });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Show
      when={!sharing()}
      fallback={
        <>
          <h1>{sharing()!.kind === 'invite' ? 'Invite to circle' : 'Sync'}</h1>
          <Share
            message={sharing()!.message}
            fileName={sharing()!.kind === 'invite' ? 'toolloop-invite' : 'toolloop-sync'}
            hint={
              sharing()!.kind === 'invite'
                ? 'Anyone who gets this can join the circle and see what its members share, so send it only to the person you mean. After they join, scan the code their app shows.'
                : 'Have another member scan this. It tells their app what you already have; it will show a code back with anything you are missing, and you may be asked to do the same once more.'
            }
          />
          <div class="actions">
            <button type="button" class="primary" onClick={() => setSharing(null)}>
              Done
            </button>
          </div>
        </>
      }
    >
      <div class="heading">
        <h1>Circles</h1>
        <button type="button" class="primary" onClick={() => setCreating(true)}>
          New circle
        </button>
      </div>
      <p class="muted">A circle is a group of friends who can see and borrow each other's tools.</p>

      <Show when={creating()}>
        <form onSubmit={create}>
          <label>
            Circle name
            <input
              name="circleName"
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
              maxLength={MAX_DISPLAY_NAME}
              required
            />
          </label>
          <div class="actions">
            <button type="button" onClick={() => setCreating(false)}>
              Cancel
            </button>
            <button type="submit" class="primary">
              Create circle
            </button>
          </div>
        </form>
      </Show>
      <Show when={error()}>
        <p class="error" role="alert">
          {error()}
        </p>
      </Show>

      <Show
        when={props.session.circles().length > 0}
        fallback={
          <Show when={!creating()}>
            <p class="empty">You are not in any circles. Create one, or scan an invite from a friend.</p>
          </Show>
        }
      >
        <ul class="tools">
          <For each={props.session.circles()}>
            {(circle) => (
              <li class="card">
                <h2>{circle.name}</h2>
                <p class="category">
                  {circle.members.map((m) => (m.isMe ? `${m.name} (you)` : m.name)).join(', ')}
                </p>
                <Show when={circle.online !== null}>
                  <p class="muted">
                    Live sync: {circle.online === 0 ? 'nobody else online' : `${circle.online} other device${circle.online === 1 ? '' : 's'} online`}
                  </p>
                </Show>
                <div class="actions">
                  <button type="button" onClick={() => share(circle.id, 'sync')}>
                    Sync
                  </button>
                  <button type="button" onClick={() => share(circle.id, 'invite')}>
                    Invite someone
                  </button>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <div class="stack">
        <button type="button" onClick={() => props.onScan()}>
          Scan an invite or sync code
        </button>
      </div>
    </Show>
  );
}
