import type { PublicKey, ToolId } from '@toolloop/core';
import { createSignal, Match, Show, Switch } from 'solid-js';
import type { Incoming, Session } from '../session';
import { formatDate } from './format';
import { Photo } from './Photo';
import { Share } from './Share';

/** Shows what a received message turned out to be, and the next step if there is one. */
export function IncomingView(props: {
  session: Session;
  incoming: Incoming;
  onDone(): void;
  onLend(tool: ToolId, to: PublicKey): void;
}) {
  const [reply, setReply] = createSignal<{ message: Uint8Array; hint: string; fileName: string; handover?: boolean } | null>(
    null,
  );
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
                              hint: `You're in. Now show this to ${incoming().from[0] ?? 'the person who invited you'}. Their app will show a code back with the circle's tools; scan that to finish.`,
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
                  <Show when={incoming().tool?.photo}>
                    {(id) => <Photo session={props.session} id={id()} name={incoming().name} large />}
                  </Show>
                  <p class="big">{incoming().name}</p>
                  <Show when={incoming().tool && incoming().tool!.owner !== incoming().from.publicKey && incoming().tool!.owner}>
                    {(owner) => (
                      <p>
                        It belongs to {props.session.person(owner()).isMe ? 'you' : props.session.person(owner()).name}.
                      </p>
                    )}
                  </Show>
                  <Show when={incoming().offer.due}>{(due) => <p>Due back by {formatDate(due())}.</p>}</Show>
                  <Show when={incoming().tool?.owner !== props.session.profile()?.publicKey}>
                    <p>
                      {incoming().offer.allowReshare || incoming().tool?.current?.allowReshare
                        ? 'You may lend it on to others.'
                        : 'You may not lend it on to others.'}
                    </p>
                  </Show>
                  <Show when={incoming().provisional} fallback={<p>Accepting records that you now have it.</p>}>
                    <div class="notice">
                      <strong>Accepting on {incoming().from.name}'s word.</strong>
                      <p>
                        Your app has not yet received this tool's history, so it cannot confirm that the records show{' '}
                        {incoming().from.name} as having it. That is checked the next time you sync. Until then it
                        appears under “Borrowed by me” as waiting for records.
                      </p>
                    </div>
                  </Show>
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
                          const message = await props.session.accept(incoming().toolId, incoming().offer.id);
                          setReply({
                            message,
                            handover: true,
                            hint: `Accepted. Show this to ${incoming().from.name} to finish, so their app knows too. If you both have live sync on, it will reach them without it.`,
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
                  <div class="actions">
                    <Show when={incoming().reply}>
                      {(reply) => (
                        <button
                          type="button"
                          onClick={() =>
                            setReply({
                              message: reply(),
                              hint: 'You and they have different records. Show them this to bring you both up to date; their app may show one back.',
                              fileName: 'toolloop-sync',
                            })
                          }
                        >
                          Sync with them
                        </button>
                      )}
                    </Show>
                    <Done />
                  </div>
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
                  <h1>
                    {incoming().reply ? 'Nearly synced' : incoming().stalled ? 'Done syncing' : 'In sync'} with “
                    {incoming().circle.name}”
                  </h1>
                  <p>
                    {incoming().added === 0
                      ? 'Nothing new for you this time.'
                      : `Received ${incoming().added} new record${incoming().added === 1 ? '' : 's'}.`}
                    {incoming().photos > 0 ? ` Received ${incoming().photos} photo${incoming().photos === 1 ? '' : 's'}.` : ''}
                  </p>
                  <Show when={incoming().refused > 0}>
                    <p class="muted">
                      {incoming().refused} record{incoming().refused === 1 ? ' was' : 's were'} not kept: outdated, or over
                      the storage limit per person.
                    </p>
                  </Show>
                  <Show
                    when={incoming().reply}
                    fallback={
                      <>
                        <Show when={incoming().stalled} fallback={<p>You both have the same records now.</p>}>
                          <p>
                            You have each sent the other everything you can, and there is nothing more to scan. Your
                            two apps still count a few records differently, which usually means one of you is on an
                            older version: close and reopen ToolLoop on both devices to update, then sync once more.
                          </p>
                        </Show>
                        <div class="actions">
                          <Done />
                        </div>
                      </>
                    }
                  >
                    {(reply) => (
                      <>
                        <Share
                          message={reply()}
                          hint="Now show this back to them. It tells their app what you have, and carries anything they are missing."
                          fileName="toolloop-sync"
                        />
                        <div class="actions">
                          <Done />
                        </div>
                      </>
                    )}
                  </Show>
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
          <Share
            message={r().message}
            hint={r().hint}
            fileName={r().fileName}
            {...(r().handover ? { handover: true } : {})}
          />
          <div class="actions"><Done /></div>
        </>
      )}
    </Show>
  );
}
