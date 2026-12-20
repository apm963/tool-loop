import type { PublicKey, ToolId } from '@toolloop/core';
import { createEffect, createSignal, For, Match, Show, Switch } from 'solid-js';
import type { Incoming, Person, Session } from '../session';
import { formatDate } from './format';
import { Photo } from './Photo';
import { Share } from './Share';

/** Shows what a received message turned out to be, and the next step if there is one. */
export function IncomingView(props: {
  session: Session;
  incoming: Incoming;
  onDone(): void;
  onLend(tool: ToolId, to: PublicKey): void;
  /** Go to the scanner, to read the code the other person's app shows next. */
  onScan(): void;
}) {
  const [reply, setReply] = createSignal<{
    message: Uint8Array;
    hint: string;
    fileName: string;
    handover?: boolean;
    /** Whether the other person's app may show a code in return, and what to call scanning it. */
    scanNext?: string;
    /** Who this is for. If live sync shows they already have everything, the code is not needed. */
    to?: Person;
  } | null>(null);
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  /** For an offer: which of this user's private notes it replaces. Undefined until they choose. */
  const [replaces, setReplaces] = createSignal<string>();
  /** For a claim: which tool already listed it is about, or '' for a new one. */
  const [existing, setExisting] = createSignal('');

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

  type Offer = Extract<Incoming, { kind: 'offer' }>;
  /** Private notes this offer could be the proper record of: ones sent to the giver, about a tool of theirs. */
  const candidates = (offer: Offer) =>
    !offer.tool || offer.tool.owner === offer.from.publicKey ? props.session.notesFrom(offer.from.publicKey) : [];
  /** The note to remove on accepting: the user's choice, else the obvious match, else none. */
  const replaced = (offer: Offer): string => {
    const choice = replaces();
    if (choice !== undefined) return choice;
    const notes = candidates(offer);
    const same = notes.find((note) => note.details.name.toLowerCase() === offer.name.toLowerCase());
    return (same ?? (notes.length === 1 ? notes[0] : undefined))?.id ?? '';
  };
  /** This user's own tools that the records show at home: what a claim could be about. */
  const atHome = () => {
    const me = props.session.profile()?.publicKey;
    return props.session.tools().filter((tool) => tool.status === 'home' && tool.current?.holder === me);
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
                              hint: `You're in. Now show this to ${incoming().from[0] ?? 'the person who invited you'}. Their app will then show a code with the circle's tools: scan it to finish.`,
                              fileName: 'toolloop-sync',
                              scanNext: 'Scan their code',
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
                  <Show when={candidates(incoming()).length > 0}>
                    <label>
                      Is this something you noted as borrowed?
                      <select name="note" onChange={(e) => setReplaces(e.currentTarget.value)}>
                        <option value="" selected={replaced(incoming()) === ''}>
                          No, keep my notes
                        </option>
                        <For each={candidates(incoming())}>
                          {(note) => (
                            <option value={note.id} selected={replaced(incoming()) === note.id}>
                              Yes: {note.details.name}, from {note.person}. Remove that note
                            </option>
                          )}
                        </For>
                      </select>
                    </label>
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
                          const note = replaced(incoming());
                          const message = await props.session.accept(incoming().toolId, incoming().offer.id);
                          if (note) await props.session.removeNote(note);
                          setReply({
                            message,
                            handover: true,
                            to: incoming().from,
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
                  <div class="actions">
                    <Show when={incoming().reply}>
                      {(reply) => (
                        <button
                          type="button"
                          onClick={() =>
                            setReply({
                              message: reply(),
                              hint: 'You and they have different records. Show them this to bring you both up to date. If their app then shows a code, scan it; if it says “In sync”, you are done.',
                              fileName: 'toolloop-sync',
                              scanNext: 'Scan their code',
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
                  <h1>
                    {incoming().from.name} would like {incoming().back ? 'back' : 'to borrow'}
                  </h1>
                  <p class="big">{incoming().tool?.name ?? 'a tool this device does not know'}</p>
                  <Show when={incoming().request.note}>
                    <blockquote>{incoming().request.note}</blockquote>
                  </Show>
                  <div class="actions">
                    <button type="button" onClick={() => props.onDone()}>
                      Close
                    </button>
                    <Show when={incoming().back && incoming().tool}>
                      {(tool) => (
                        <button type="button" class="primary" onClick={() => props.onLend(tool().tool, incoming().from.publicKey)}>
                          Return it
                        </button>
                      )}
                    </Show>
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

            <Match when={props.incoming.kind === 'claim' && props.incoming}>
              {(incoming) => (
                <>
                  <h1>{incoming().from.name} says they have your</h1>
                  <p class="big">{incoming().claim.name}</p>
                  <Show when={incoming().claim.make || incoming().claim.model}>
                    <p class="category">{[incoming().claim.make, incoming().claim.model].filter(Boolean).join(' ')}</p>
                  </Show>
                  <Show when={incoming().claim.notes}>
                    <blockquote>{incoming().claim.notes}</blockquote>
                  </Show>
                  <p>
                    Borrowed on {formatDate(incoming().claim.since)}
                    {incoming().claim.due === undefined ? '' : `, due back ${formatDate(incoming().claim.due!)}`}.
                  </p>
                  <p>
                    If that is right, confirming puts it on your list of tools and offers it to {incoming().from.name}{' '}
                    as a loan. Nothing is recorded as lent until they accept.
                  </p>
                  <Show when={atHome().length > 0}>
                    <label>
                      Which tool is it?
                      <select name="existing" onChange={(e) => setExisting(e.currentTarget.value)}>
                        <option value="">One not on my list yet: add it</option>
                        <For each={atHome()}>{(tool) => <option value={tool.tool}>{tool.name}</option>}</For>
                      </select>
                    </label>
                  </Show>
                  <div class="actions">
                    <button type="button" onClick={() => props.onDone()}>
                      Not mine
                    </button>
                    <button
                      type="button"
                      class="primary"
                      disabled={busy()}
                      onClick={() =>
                        run(async () => {
                          const chosen = atHome().find((tool) => tool.tool === existing());
                          const { message } = await props.session.confirmClaim(incoming().claim, chosen?.tool);
                          setReply({
                            message,
                            handover: true,
                            to: incoming().from,
                            hint: `Confirmed. Show this to ${incoming().from.name} so they can accept. Their app will then show a code: scan it to finish.`,
                            fileName: 'toolloop-handover',
                            scanNext: 'Scan their confirmation',
                          });
                        })
                      }
                    >
                      Confirm and offer it
                    </button>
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
                          hint="Now show this back to them. Their app will then either say “In sync”, and you are both done, or show one more code for you to scan."
                          fileName="toolloop-sync"
                        />
                        <div class="actions">
                          <button type="button" onClick={() => props.onScan()}>
                            Scan their code
                          </button>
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
      {(r) => {
        // Latches: once live sync has delivered it, later changes must not bring the code back.
        const [delivered, setDelivered] = createSignal(false);
        createEffect(() => {
          const to = r().to;
          if (to && props.session.caughtUp(to.publicKey)) setDelivered(true);
        });
        return (
          <>
            <Show
              when={!delivered()}
              fallback={
                <>
                  <p class="big">Done.</p>
                  <p>{r().to?.name}'s app already has this over live sync. There is nothing to scan.</p>
                </>
              }
            >
              <Share
                message={r().message}
                hint={r().hint}
                fileName={r().fileName}
                {...(r().handover ? { handover: true } : {})}
              />
            </Show>
            <div class="actions">
              <Show when={r().scanNext && !delivered()}>
                <button type="button" onClick={() => props.onScan()}>
                  {r().scanNext}
                </button>
              </Show>
              <Done />
            </div>
          </>
        );
      }}
    </Show>
  );
}
