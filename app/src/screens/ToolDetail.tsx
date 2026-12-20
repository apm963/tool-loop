import type { EventId, PublicKey, ToolId } from '@toolloop/core';
import { createSignal, For, Match, Show, Switch } from 'solid-js';
import { MAX_DISPLAY_NAME, type Session } from '../session';
import { dateInput, describeEntry, endOfDay, formatDate, startOfDay, whereabouts } from '../ui/format';
import { More } from '../ui/More';
import { Photo } from '../ui/Photo';
import { Share } from '../ui/Share';
import { ToolForm } from './ToolForm';

type Mode =
  | { name: 'view' }
  | { name: 'edit' }
  | { name: 'hand-over' }
  /** Noting, privately, that the tool is with someone who does not use ToolLoop. */
  | { name: 'note-out' }
  | { name: 'share'; message: Uint8Array; to: string; toKey: PublicKey; offer: EventId | null };

export function ToolDetail(props: {
  session: Session;
  tool: ToolId;
  lendTo?: PublicKey;
  onBack(): void;
  /** Write a request about this tool: to borrow it, or (`back`) to have it returned. */
  onRequest(tool: ToolId, back: boolean): void;
  onScan(): void;
}) {
  const [mode, setMode] = createSignal<Mode>(props.lendTo ? { name: 'hand-over' } : { name: 'view' });
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [to, setTo] = createSignal<string>(props.lendTo ?? '');
  const tool = () => props.session.tool(props.tool);
  /** This user's private note that the tool is with someone outside ToolLoop, if there is one. */
  const noted = () => props.session.lentNote(props.tool);
  const [due, setDue] = createSignal(noted()?.due === undefined ? '' : dateInput(noted()!.due!));
  const [allowReshare, setAllowReshare] = createSignal(false);
  /** Whether the handover being made is the proper record of the noted loan. */
  const [fromNote, setFromNote] = createSignal(true);
  const [outPerson, setOutPerson] = createSignal('');
  const [outSince, setOutSince] = createSignal(dateInput(Date.now()));
  const [outDue, setOutDue] = createSignal('');
  const [outPause, setOutPause] = createSignal(true);

  const me = () => props.session.profile()?.publicKey;
  const mine = () => tool()?.owner === me();
  const holding = () => tool()?.current?.holder === me();
  const recipients = () => {
    const view = tool();
    return view ? props.session.recipients(view) : [];
  };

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

  /** The person picked in the form, defaulting to the first on the list. */
  const chosen = () => recipients().find((r) => r.person.publicKey === to()) ?? recipients()[0];
  /** Whether any recipient would be a new loan rather than a return. */
  const canLendOn = () => recipients().some((r) => !r.isReturn);

  const handOver = (event: SubmitEvent) => {
    event.preventDefault();
    const receiver = chosen();
    if (!receiver) return;
    void run(async () => {
      // A return has no terms; a loan may have a due date, and the owner decides about lending on.
      const dueAt = receiver.isReturn ? undefined : endOfDay(due());
      const since = mine() && !receiver.isReturn && fromNote() ? noted()?.since : undefined;
      const message = await props.session.offer(props.tool, receiver.person.publicKey, {
        ...(dueAt === undefined ? {} : { due: dueAt }),
        ...(since === undefined ? {} : { since }),
        ...(mine() && allowReshare() ? { allowReshare: true } : {}),
      });
      // The offer just made is the one open offer from us to them.
      const offer = tool()?.current?.pendingOffers.find((o) => o.from === me() && o.to === receiver.person.publicKey);
      setMode({ name: 'share', message, to: receiver.person.name, toKey: receiver.person.publicKey, offer: offer?.id ?? null });
    });
  };

  const noteOut = (event: SubmitEvent) => {
    event.preventDefault();
    void run(async () => {
      const since = startOfDay(outSince());
      if (since === undefined) throw new Error('Enter the date you lent it.');
      const dueAt = endOfDay(outDue());
      await props.session.noteLent(props.tool, {
        person: outPerson(),
        since,
        ...(dueAt === undefined ? {} : { due: dueAt }),
        pause: outPause(),
      });
      setMode({ name: 'view' });
    });
  };

  return (
    <Show when={tool()} fallback={<p class="empty">This tool is not known on this device.</p>}>
      {(view) => (
        <Switch>
          <Match when={mode().name === 'edit'}>
            <h1>Edit tool</h1>
            <ToolForm
              session={props.session}
              initial={view()}
              submitLabel="Save changes"
              onCancel={() => setMode({ name: 'view' })}
              onSubmit={async (details) => {
                await props.session.editTool(props.tool, details);
                setMode({ name: 'view' });
              }}
            />
          </Match>

          <Match when={mode().name === 'note-out'}>
            <h1>Note a loan of {view().name}</h1>
            <p class="muted">For lending to someone who does not use ToolLoop. Only you can see the note.</p>
            <form onSubmit={noteOut}>
              <label>
                Lent to
                <input
                  name="person"
                  value={outPerson()}
                  onInput={(e) => setOutPerson(e.currentTarget.value)}
                  maxLength={MAX_DISPLAY_NAME}
                  required
                />
              </label>
              <div class="pair">
                <label>
                  Since
                  <input type="date" name="since" value={outSince()} onInput={(e) => setOutSince(e.currentTarget.value)} required />
                </label>
                <label>
                  Due back <span class="optional">optional</span>
                  <input type="date" name="due" value={outDue()} onInput={(e) => setOutDue(e.currentTarget.value)} />
                </label>
              </div>
              <Show when={view().listing === 'listed'}>
                <label class="check">
                  <input type="checkbox" name="pause" checked={outPause()} onChange={(e) => setOutPause(e.currentTarget.checked)} />
                  <span>
                    Show it to my circles as “not lending right now”
                    <span class="optional"> That is all they see: not who has it, nor that it is out.</span>
                  </span>
                </label>
              </Show>
              <Show when={error()}>
                <p class="error" role="alert">
                  {error()}
                </p>
              </Show>
              <div class="actions">
                <button type="button" onClick={() => setMode({ name: 'view' })}>
                  Cancel
                </button>
                <button type="submit" class="primary" disabled={busy()}>
                  Save note
                </button>
              </div>
            </form>
          </Match>

          <Match when={mode().name === 'hand-over'}>
            <h1>{mine() ? 'Lend' : canLendOn() ? 'Return or lend on' : 'Return'} {view().name}</h1>
            <Show
              when={recipients().length > 0}
              fallback={
                <>
                  <p>
                    {mine()
                      ? 'There is nobody to lend to yet. Invite someone to a circle first.'
                      : 'Nobody you can return this to is in a circle with you.'}
                  </p>
                  <div class="actions">
                    <button type="button" onClick={() => setMode({ name: 'view' })}>
                      Back
                    </button>
                  </div>
                </>
              }
            >
              <form onSubmit={handOver}>
                <label>
                  {mine() ? 'Lend to' : 'Hand to'}
                  <select name="to" onChange={(e) => setTo(e.currentTarget.value)}>
                    <For each={recipients()}>
                      {(r) => (
                        <option value={r.person.publicKey} selected={r.person.publicKey === chosen()?.person.publicKey}>
                          {mine() ? r.person.name : `${r.person.name} (${r.isReturn ? 'return' : 'lend on'})`}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
                <Show when={chosen() && !chosen()!.isReturn}>
                  <label>
                    Due back <span class="optional">optional</span>
                    <input type="date" name="due" value={due()} onInput={(e) => setDue(e.currentTarget.value)} />
                  </label>
                </Show>
                <Show when={mine() && noted() && chosen() && !chosen()!.isReturn && noted()}>
                  {(note) => (
                    <label class="check">
                      <input type="checkbox" name="fromNote" checked={fromNote()} onChange={(e) => setFromNote(e.currentTarget.checked)} />
                      <span>
                        This is {note().person}, who has had it since {formatDate(note().since)}
                        <span class="optional"> The record will say so, and replace your note once they accept.</span>
                      </span>
                    </label>
                  )}
                </Show>
                <Show when={mine()}>
                  <label class="check">
                    <input
                      type="checkbox"
                      name="allowReshare"
                      checked={allowReshare()}
                      onChange={(e) => setAllowReshare(e.currentTarget.checked)}
                    />
                    <span>
                      They may lend it on to others
                      <span class="optional"> You will still see who has it, once that reaches you.</span>
                    </span>
                  </label>
                </Show>
                <Show when={!mine() && chosen() && !chosen()!.isReturn}>
                  <p class="muted">
                    {props.session.person(view().owner).name} allowed this tool to be lent on. You stay responsible to
                    whoever lent it to you.
                  </p>
                </Show>
                <Show when={error()}>
                  <p class="error" role="alert">
                    {error()}
                  </p>
                </Show>
                <div class="actions">
                  <button type="button" onClick={() => setMode({ name: 'view' })}>
                    Cancel
                  </button>
                  <button type="submit" class="primary" disabled={busy()}>
                    Create handover code
                  </button>
                </div>
              </form>
            </Show>
          </Match>

          <Match when={mode().name === 'share' && (mode() as Extract<Mode, { name: 'share' }>)}>
            {(share) => {
              // With live sync on, the other device may get the offer, and send back the
              // acceptance, without any code being scanned. The screen follows what happened.
              const stillOpen = () => view().current?.pendingOffers.some((o) => o.id === share().offer) ?? false;
              const accepted = () => !stillOpen() && view().current?.holder === share().toKey;
              const delivered = () => stillOpen() && props.session.caughtUp(share().toKey);
              return (
                <>
                  <h1>Hand over {view().name}</h1>
                  <Switch>
                    <Match when={accepted()}>
                      <p class="big">Done.</p>
                      <p>
                        {share().to} accepted, and it reached this device over live sync. {view().name} is now recorded
                        as with {share().to}. There is nothing to scan.
                      </p>
                    </Match>
                    <Match when={delivered()}>
                      <p class="big">Sent to {share().to}.</p>
                      <p>
                        Their app already has this offer over live sync, under “Waiting for you”. When they accept, this
                        screen will update by itself. There is nothing to scan.
                      </p>
                    </Match>
                    <Match when={true}>
                      <Show when={props.session.canNotify(share().toKey)}>
                        <p role="status">
                          {share().to} has been sent a notification and can accept from it. If you are together, they
                          can scan this instead.
                        </p>
                      </Show>
                      <Share
                        message={share().message}
                        hint={`Ask ${share().to} to scan this. Nothing is recorded until they accept. Their app will then show a code: scan it to finish.`}
                        fileName="toolloop-handover"
                        handover
                      />
                    </Match>
                  </Switch>
                  <div class="actions">
                    <Show when={!accepted() && !delivered()}>
                      <button type="button" onClick={() => props.onScan()}>
                        Scan their confirmation
                      </button>
                    </Show>
                    <button type="button" class="primary" onClick={() => setMode({ name: 'view' })}>
                      Done
                    </button>
                  </div>
                </>
              );
            }}
          </Match>

          <Match when={true}>
            <button type="button" class="back" onClick={() => props.onBack()}>
              ← Back
            </button>
            <Show when={view().photo}>
              <Photo session={props.session} id={view().photo} name={view().name} large />
            </Show>
            <h1>{view().name}</h1>
            <Show when={view().category}>
              {(category) => <p class="category">{props.session.categoryLabel(category())}</p>}
            </Show>
            <Show when={view().make || view().model}>
              <p class="category">{[view().make, view().model].filter(Boolean).join(' ')}</p>
            </Show>
            <Show when={view().notes}>
              <p class="notes">{view().notes}</p>
            </Show>
            <p>
              <span class="badge" data-status={view().status}>
                {whereabouts(props.session, view())}
              </span>{' '}
              <Show when={props.session.overdue(view())}>
                <span class="badge" data-overdue>
                  Overdue
                </span>
              </Show>
            </p>
            <Show when={!mine()}>
              <p>Belongs to {props.session.person(view().owner).name}.</p>
            </Show>
            <Show when={view().status === 'onLoan' && view().current}>
              {(current) => (
                <>
                  <Show when={current().loans.length > 1}>
                    <p class="chain">
                      {[view().owner, ...current().loans.map((l) => l.holder)]
                        .map((p) => (props.session.person(p).isMe ? 'You' : props.session.person(p).name))
                        .join(' → ')}
                    </p>
                  </Show>
                  <p class="muted">
                    {current().allowReshare ? 'May be lent on to others.' : 'May not be lent on to others.'}
                  </p>
                </>
              )}
            </Show>

            <Show when={view().status === 'home' && noted()}>
              {(note) => (
                <div class="notice">
                  <strong>
                    You noted this as lent to {note().person} on {formatDate(note().since)}
                    {note().due === undefined ? '' : `, due back ${formatDate(note().due!)}`}.
                  </strong>
                  <p>Only you can see this note.</p>
                  <More>
                    <p>
                      {note().person} does not use ToolLoop, so nobody has signed anything: this is a note to yourself.
                      Your circles still see the tool as at home{note().paused ? ', marked “not lending right now”' : ''}.
                    </p>
                    <p>
                      If {note().person} joins one of your circles, use “Lend this” to record the loan properly. The
                      note is removed once they accept.
                    </p>
                  </More>
                  <div class="actions">
                    <button type="button" disabled={busy()} onClick={() => run(() => props.session.removeNote(note().id))}>
                      It is back: remove note
                    </button>
                  </div>
                </div>
              )}
            </Show>
            <Show when={view().needsUpdate}>
              <div class="notice">
                <strong>Update ToolLoop to see this tool properly.</strong>
                <p>
                  Someone has recorded something about this tool with a newer version of the app, which this version
                  cannot interpret. What you see here may be out of date, and you cannot hand it over or reclaim it
                  from this device until the app is updated. Closing and reopening the app usually updates it.
                </p>
              </div>
            </Show>
            <Show when={props.session.awaitingRecords().find((a) => a.toolId === props.tool)}>
              {(awaiting) => (
                <div class="notice">
                  <strong>You accepted this from {awaiting().from.name}.</strong>
                  <p>
                    Your app has not received this tool's history yet, so it cannot show it as with you or let you
                    hand it on. Sync with {awaiting().from.name}, or anyone else in the circle, to bring it up to date.
                  </p>
                </div>
              )}
            </Show>
            <Show when={props.session.mismatched(view())}>
              <div class="notice">
                <strong>A handover to you did not match this tool's records.</strong>
                <p>
                  You accepted it from someone the records say did not have it at the time. If you do have the tool,
                  ask {mine() ? 'whoever gave it to you' : props.session.person(view().owner).name} to sort out the
                  record: the owner can mark where it really is.
                </p>
              </div>
            </Show>

            <Show when={view().status === 'forked'}>
              <div class="notice">
                <strong>The records disagree about who has this.</strong>
                <ul>
                  <For each={view().branches}>
                    {(branch) => (
                      <li>
                        One says:{' '}
                        {branch.holder ? `with ${props.session.person(branch.holder).name}` : 'lost'}
                      </li>
                    )}
                  </For>
                </ul>
                <p>
                  {mine()
                    ? 'Find out where it really is, then mark it as back with you or lost to settle the record.'
                    : 'Only the owner can settle this.'}
                </p>
              </div>
            </Show>

            <For each={view().current?.pendingOffers.filter((o) => o.from === me()) ?? []}>
              {(offer) => (
                <div class="notice">
                  <strong>Waiting for {props.session.person(offer.to).name} to accept.</strong>
                  <Show when={offer.due}>{(d) => <p>Due back {formatDate(d())}.</p>}</Show>
                  <div class="actions">
                    <button
                      type="button"
                      onClick={() =>
                        run(async () => {
                          setMode({
                            name: 'share',
                            message: props.session.offerMessage(props.tool, offer.id),
                            to: props.session.person(offer.to).name,
                            toKey: offer.to,
                            offer: offer.id,
                          });
                        })
                      }
                    >
                      Show the code again
                    </button>
                  </div>
                </div>
              )}
            </For>

            <Show when={error()}>
              <p class="error" role="alert">
                {error()}
              </p>
            </Show>

            <div class="stack">
              <Show when={holding() && view().status !== 'forked'}>
                <button type="button" class="primary" onClick={() => setMode({ name: 'hand-over' })}>
                  {mine() ? 'Lend this' : canLendOn() ? 'Return or lend on' : 'Return this'}
                </button>
              </Show>
              <Show when={mine() && holding() && view().status === 'home' && !noted()}>
                <button type="button" onClick={() => setMode({ name: 'note-out' })}>
                  Lent to someone not on ToolLoop
                </button>
              </Show>
              <Show when={!mine() && !holding() && view().status === 'home' && view().listing === 'listed'}>
                <button type="button" class="primary" onClick={() => props.onRequest(props.tool, false)}>
                  Ask to borrow
                </button>
              </Show>
              <Show when={props.session.canRecall(view())}>
                <button type="button" class="primary" onClick={() => props.onRequest(props.tool, true)}>
                  Ask for it back
                </button>
              </Show>
              <Show when={mine() && view().status !== 'home'}>
                <button type="button" disabled={busy()} onClick={() => run(() => props.session.reclaim(props.tool, 'returned'))}>
                  Mark as back with me
                </button>
              </Show>
              <Show when={mine() && view().status !== 'home' && view().status !== 'lost'}>
                <button type="button" disabled={busy()} onClick={() => run(() => props.session.reclaim(props.tool, 'lost'))}>
                  Mark as lost
                </button>
              </Show>
              <Show when={mine()}>
                <button type="button" onClick={() => setMode({ name: 'edit' })}>
                  Edit details
                </button>
              </Show>
            </div>

            <Show when={view().extra || view().unrecognised.length > 0}>
              <details class="more">
                <summary>From a newer version of ToolLoop</summary>
                <p class="muted">
                  This version of the app does not know how to present the following, so it is shown as recorded.
                  Updating the app should make sense of it.
                </p>
                <Show when={view().extra}>
                  {(extra) => (
                    <>
                      <h3>Extra details</h3>
                      <pre>{JSON.stringify(extra(), null, 2)}</pre>
                    </>
                  )}
                </Show>
                <For each={view().unrecognised}>
                  {(item) => (
                    <>
                      <h3>
                        {item.critical ? 'Must be understood' : 'Can be ignored'}, from{' '}
                        {props.session.person(item.author).name}
                        {item.ts === undefined ? '' : `, ${formatDate(item.ts)}`}
                      </h3>
                      <pre>{JSON.stringify(item.fields, null, 2)}</pre>
                    </>
                  )}
                </For>
              </details>
            </Show>

            <section>
              <h2>History</h2>
              <ol class="history">
                <For each={[...view().history].reverse()}>
                  {(entry) => (
                    <li>
                      <span>{describeEntry(props.session, entry)}</span>
                      <time>{formatDate(entry.at)}</time>
                    </li>
                  )}
                </For>
              </ol>
            </section>
          </Match>
        </Switch>
      )}
    </Show>
  );
}
