import type { PublicKey, ToolId } from '@toolloop/core';
import { createSignal, For, Match, Show, Switch } from 'solid-js';
import type { Session } from '../session';
import { describeEntry, endOfDay, formatDate, whereabouts } from '../ui/format';
import { Share } from '../ui/Share';
import { ToolForm } from './ToolForm';

type Mode = { name: 'view' } | { name: 'edit' } | { name: 'hand-over' } | { name: 'share'; message: Uint8Array; to: string };

export function ToolDetail(props: { session: Session; tool: ToolId; lendTo?: PublicKey; onBack(): void; onRequest(tool: ToolId): void }) {
  const [mode, setMode] = createSignal<Mode>(props.lendTo ? { name: 'hand-over' } : { name: 'view' });
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [to, setTo] = createSignal<string>(props.lendTo ?? '');
  const [due, setDue] = createSignal('');
  const [allowReshare, setAllowReshare] = createSignal(false);

  const tool = () => props.session.tool(props.tool);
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
      const message = await props.session.offer(props.tool, receiver.person.publicKey, {
        ...(dueAt === undefined ? {} : { due: dueAt }),
        ...(mine() && allowReshare() ? { allowReshare: true } : {}),
      });
      setMode({ name: 'share', message, to: receiver.person.name });
    });
  };

  return (
    <Show when={tool()} fallback={<p class="empty">This tool is not known on this device.</p>}>
      {(view) => (
        <Switch>
          <Match when={mode().name === 'edit'}>
            <h1>Edit tool</h1>
            <ToolForm
              categories={props.session.categories().map((c) => c.label)}
              initial={view()}
              submitLabel="Save changes"
              onCancel={() => setMode({ name: 'view' })}
              onSubmit={async (details) => {
                await props.session.editTool(props.tool, details);
                setMode({ name: 'view' });
              }}
            />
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
            {(share) => (
              <>
                <h1>Hand over {view().name}</h1>
                <Share
                  message={share().message}
                  hint={`Ask ${share().to} to scan this. Nothing is recorded until they accept and you scan their confirmation.`}
                  fileName="toolloop-handover"
                />
                <div class="actions">
                  <button type="button" class="primary" onClick={() => setMode({ name: 'view' })}>
                    Done
                  </button>
                </div>
              </>
            )}
          </Match>

          <Match when={true}>
            <button type="button" class="back" onClick={() => props.onBack()}>
              ← Back
            </button>
            <h1>{view().name}</h1>
            <Show when={view().category}>
              {(category) => <p class="category">{props.session.categoryLabel(category())}</p>}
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
              <Show when={!mine() && !holding() && view().status === 'home' && view().listing === 'listed'}>
                <button type="button" class="primary" onClick={() => props.onRequest(props.tool)}>
                  Ask to borrow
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
