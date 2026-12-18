import type { PublicKey, ToolId } from '@toolloop/core';
import { createSignal, Match, Show, Switch } from 'solid-js';
import type { Incoming, Session } from '../session';
import { formatDate } from './format';
import { Share } from './Share';

/** Shows what a received message turned out to be, and the next step if there is one. */
export function IncomingView(props: {
  session: Session;
  incoming: Incoming;
  onDone(): void;
  onLend(tool: ToolId, to: PublicKey): void;
}) {
  const [reply, setReply] = createSignal<{ message: Uint8Array; hint: string; fileName: string } | null>(null);
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };

  const Done = () => (
    <button type="button" class="primary" onClick={() => props.onDone()}>
      Done
    </button>
  );

  return (
    <Show
      when={reply()}
      fallback={
        <>
          <Switch>
            <Match when={props.incoming.kind === 'error' && props.incoming}>
              {(incoming) => (
                <>
                  <h1>That didn't work</h1>
                  <p class="error" role="alert">
                    {incoming().message}
                  </p>
                  <div class="actions"><Done /></div>
                </>
              )}
            </Match>

            <Match when={props.incoming.kind === 'invite' && props.incoming}>
              {(incoming) => (
                <>
                  <h1>Join “{incoming().invite.name}”?</h1>
                  <Show when={incoming().from.length > 0}>
                    <p>Invited by {incoming().from.join(', ')}.</p>
                  </Show>
                  <Show
                    when={!incoming().alreadyMember}
                    fallback={<p>You are already in this circle.</p>}
                  >
                    <p>Members of a circle can see each other's names and tools, and who has borrowed what.</p>
                  </Show>
                  <div class="actions">
                    <button type="button" onClick={() => props.onDone()}>
                      {incoming().alreadyMember ? 'Close' : 'Not now'}
                    </button>
                    <Show when={!incoming().alreadyMember}>
                      <button
                        type="button"
                        class="primary"
                        disabled={busy()}
                        onClick={() =>
                          run(async () => {
                            const circle = await props.session.join(incoming().invite);
                            setReply({
                              message: props.session.syncMessage(circle),
                              hint: `You're in. Now show this to ${incoming().from[0] ?? 'the person who invited you'} so they know you have joined and can see your tools. Then ask them to show you theirs.`,
                              fileName: 'toolloop-sync',
                            });
                          })
                        }
                      >
                        Join circle
                      </button>
                    </Show>
                  </div>
                </>
              )}
            </Match>

            <Match when={props.incoming.kind === 'offer' && props.incoming}>
              {(incoming) => (
                <>
                  <h1>{incoming().from.name} is handing you</h1>
                  <p class="big">{incoming().tool.name}</p>
                  <Show when={incoming().tool.owner !== incoming().from.publicKey && incoming().tool.owner}>
                    {(owner) => (
                      <p>
                        It belongs to {props.session.person(owner()).isMe ? 'you' : props.session.person(owner()).name}.
                      </p>
                    )}
                  </Show>
                  <Show when={incoming().offer.due}>{(due) => <p>Due back by {formatDate(due())}.</p>}</Show>
                  <p>Accepting records that you now have it.</p>
                  <div class="actions">
                    <button type="button" onClick={() => props.onDone()}>
                      Not now
                    </button>
                    <button
                      type="button"
                      class="primary"
                      disabled={busy()}
                      onClick={() =>
                        run(async () => {
                          const message = await props.session.accept(incoming().tool.tool, incoming().offer.id);
                          setReply({
                            message,
                            hint: `Accepted. Show this to ${incoming().from.name} to finish, so their app knows too.`,
                            fileName: 'toolloop-accepted',
                          });
                        })
                      }
                    >
                      Accept
                    </button>
                  </div>
                </>
              )}
            </Match>

            <Match when={props.incoming.kind === 'transferred' && props.incoming}>
              {(incoming) => (
                <>
                  <h1>All recorded</h1>
                  <p>
                    <strong>{incoming().tool.name}</strong> is now{' '}
                    {incoming().holder ? (incoming().holder!.isMe ? 'with you' : `with ${incoming().holder!.name}`) : 'unaccounted for'}.
                  </p>
                  <div class="actions"><Done /></div>
                </>
              )}
            </Match>

            <Match when={props.incoming.kind === 'request' && props.incoming}>
              {(incoming) => (
                <>
                  <h1>{incoming().from.name} would like to borrow</h1>
                  <p class="big">{incoming().tool?.name ?? 'a tool this device does not know'}</p>
                  <Show when={incoming().request.note}>
                    <blockquote>{incoming().request.note}</blockquote>
                  </Show>
                  <div class="actions">
                    <button type="button" onClick={() => props.onDone()}>
                      Close
                    </button>
                    <Show when={incoming().tool?.owner === props.session.profile()?.publicKey && incoming().tool}>
                      {(tool) => (
                        <button type="button" class="primary" onClick={() => props.onLend(tool().tool, incoming().from.publicKey)}>
                          Lend it to them
                        </button>
                      )}
                    </Show>
                  </div>
                </>
              )}
            </Match>

            <Match when={props.incoming.kind === 'synced' && props.incoming}>
              {(incoming) => (
                <>
                  <h1>Synced with “{incoming().circle.name}”</h1>
                  <p>
                    {incoming().added === 0
                      ? 'You already had everything in it.'
                      : `Received ${incoming().added} new record${incoming().added === 1 ? '' : 's'}.`}
                  </p>
                  <div class="actions">
                    <button
                      type="button"
                      onClick={() =>
                        setReply({
                          message: props.session.syncMessage(incoming().circle.id),
                          hint: 'Show this to them so they have everything you have.',
                          fileName: 'toolloop-sync',
                        })
                      }
                    >
                      Send them yours
                    </button>
                    <Done />
                  </div>
                </>
              )}
            </Match>
          </Switch>
          <Show when={error()}>
            <p class="error" role="alert">
              {error()}
            </p>
          </Show>
        </>
      }
    >
      {(r) => (
        <>
          <Share message={r().message} hint={r().hint} fileName={r().fileName} />
          <div class="actions"><Done /></div>
        </>
      )}
    </Show>
  );
}
