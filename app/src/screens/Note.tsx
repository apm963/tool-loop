import type { PublicKey } from '@toolloop/core';
import type { BorrowedNote } from '@toolloop/storage';
import { createSignal, For, Match, Show, Switch } from 'solid-js';
import { MAX_DISPLAY_NAME, type Person, type Session } from '../session';
import { dateInput, endOfDay, formatDate, startOfDay } from '../ui/format';
import { More } from '../ui/More';
import { Photo } from '../ui/Photo';
import { Share } from '../ui/Share';
import { ToolForm } from './ToolForm';

type Mode = { name: 'view' } | { name: 'edit' } | { name: 'link' } | { name: 'share'; message: Uint8Array; to: Person };

/**
 * A private note of a tool borrowed from someone who does not use ToolLoop:
 * making one, reading it, and, once its owner has joined, asking them to turn
 * it into a proper record.
 */
export function NoteScreen(props: { session: Session; /** Null to write a new note. */ note: string | null; onBack(): void }) {
  const note = () => {
    const found = props.note ? props.session.note(props.note) : null;
    return found?.kind === 'borrowed' ? found : null;
  };
  const [mode, setMode] = createSignal<Mode>(props.note ? { name: 'view' } : { name: 'edit' });
  const [person, setPerson] = createSignal(note()?.person ?? '');
  const [since, setSince] = createSignal(dateInput(note()?.since ?? Date.now()));
  const [due, setDue] = createSignal(note()?.due === undefined ? '' : dateInput(note()!.due!));
  const [to, setTo] = createSignal('');
  const [confirming, setConfirming] = createSignal(false);
  const [notified, setNotified] = createSignal(false);
  const [error, setError] = createSignal('');

  /** Everyone this user shares a circle with: the people a note could be sent to. */
  const members = () => {
    const seen = new Map<PublicKey, Person>();
    for (const circle of props.session.circles()) for (const m of circle.members) if (!m.isMe) seen.set(m.publicKey, m);
    return [...seen.values()];
  };
  const chosen = () => members().find((m) => m.publicKey === to()) ?? members()[0];

  const send = async (event: SubmitEvent, current: BorrowedNote) => {
    event.preventDefault();
    const receiver = chosen();
    if (!receiver) return;
    setError('');
    try {
      const message = await props.session.claimMessage(current.id, receiver.publicKey);
      setMode({ name: 'share', message, to: receiver });
      void props.session.notify(receiver.publicKey, message).then(setNotified);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Switch>
      <Match when={mode().name === 'edit'}>
        <h1>{note() ? 'Edit note' : 'Note a borrowed tool'}</h1>
        <Show when={!note()}>
          <p class="muted">For something you borrowed from a person who does not use ToolLoop. Only you can see it.</p>
        </Show>
        <ToolForm
          session={props.session}
          {...(note() ? { initial: note()!.details } : {})}
          submitLabel={note() ? 'Save changes' : 'Save note'}
          onCancel={() => (note() ? setMode({ name: 'view' }) : props.onBack())}
          onSubmit={async (details) => {
            const from = startOfDay(since());
            if (from === undefined) throw new Error('Enter the date you borrowed it.');
            const dueAt = endOfDay(due());
            const { listing: _listing, ...rest } = details;
            await props.session.saveBorrowedNote({
              ...(note() ? { id: note()!.id } : {}),
              person: person(),
              details: rest,
              since: from,
              ...(dueAt === undefined ? {} : { due: dueAt }),
            });
            if (note()) setMode({ name: 'view' });
            else props.onBack();
          }}
        >
          <label>
            Borrowed from
            <input
              name="person"
              value={person()}
              onInput={(e) => setPerson(e.currentTarget.value)}
              maxLength={MAX_DISPLAY_NAME}
              required
            />
          </label>
          <div class="pair">
            <label>
              Since
              <input type="date" name="since" value={since()} onInput={(e) => setSince(e.currentTarget.value)} required />
            </label>
            <label>
              Due back <span class="optional">optional</span>
              <input type="date" name="due" value={due()} onInput={(e) => setDue(e.currentTarget.value)} />
            </label>
          </div>
        </ToolForm>
      </Match>

      <Match when={!note()}>
        <p class="empty">This note is no longer on this device.</p>
        <div class="actions">
          <button type="button" onClick={() => props.onBack()}>
            Back
          </button>
        </div>
      </Match>

      <Match when={mode().name === 'link' && note()}>
        {(current) => (
          <>
            <h1>Make it a proper record</h1>
            <Show
              when={members().length > 0}
              fallback={
                <>
                  <p>
                    Once {current().person} uses ToolLoop, invite them to a circle (under “Circles”), then come back
                    here.
                  </p>
                  <div class="actions">
                    <button type="button" onClick={() => setMode({ name: 'view' })}>
                      Back
                    </button>
                  </div>
                </>
              }
            >
              <p>
                If {current().person} is in one of your circles now, send them this note. Confirming it adds{' '}
                {current().details.name} to their tools and offers it to you as a loan.
              </p>
              <form onSubmit={(e) => send(e, current())}>
                <label>
                  {current().person} is
                  <select name="to" onChange={(e) => setTo(e.currentTarget.value)}>
                    <For each={members()}>
                      {(m) => (
                        <option value={m.publicKey} selected={m.publicKey === chosen()?.publicKey}>
                          {m.name}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
                <Show when={error()}>
                  <p class="error" role="alert">
                    {error()}
                  </p>
                </Show>
                <div class="actions">
                  <button type="button" onClick={() => setMode({ name: 'view' })}>
                    Cancel
                  </button>
                  <button type="submit" class="primary">
                    Create message
                  </button>
                </div>
              </form>
            </Show>
          </>
        )}
      </Match>

      <Match when={mode().name === 'share' && (mode() as Extract<Mode, { name: 'share' }>)}>
        {(share) => (
          <>
            <h1>Send to {share().to.name}</h1>
            <Show when={notified()}>
              <p role="status">{share().to.name} has been sent a notification with this. You do not need to send it again.</p>
            </Show>
            <Share
              message={share().message}
              hint={`Send this to ${share().to.name}. If they confirm, their app offers the tool to you: accept, and the real record replaces this note.`}
              fileName="toolloop-note"
            />
            <div class="actions">
              <button type="button" class="primary" onClick={() => setMode({ name: 'view' })}>
                Done
              </button>
            </div>
          </>
        )}
      </Match>

      <Match when={note()}>
        {(current) => (
          <>
            <button type="button" class="back" onClick={() => props.onBack()}>
              ← Back
            </button>
            <Show when={current().details.photo}>
              <Photo session={props.session} id={current().details.photo} name={current().details.name} large />
            </Show>
            <h1>{current().details.name}</h1>
            <Show when={current().details.category}>
              {(category) => <p class="category">{props.session.categoryLabel(category())}</p>}
            </Show>
            <Show when={current().details.make || current().details.model}>
              <p class="category">{[current().details.make, current().details.model].filter(Boolean).join(' ')}</p>
            </Show>
            <Show when={current().details.notes}>
              <p class="notes">{current().details.notes}</p>
            </Show>
            <p>
              <span class="badge">Your note</span>{' '}
              <Show when={props.session.noteOverdue(current())}>
                <span class="badge" data-overdue>
                  Overdue
                </span>
              </Show>
            </p>
            <p>
              Borrowed from {current().person} on {formatDate(current().since)}
              {current().due === undefined ? '' : `, due back ${formatDate(current().due!)}`}.
            </p>
            <p class="muted">Only you can see this.</p>
            <More>
              <p>
                {current().person} does not use ToolLoop, so nobody has signed anything: this is a note to yourself. It
                stays on this device, is never sent to your circles, and is included in your backups.
              </p>
              <p>
                If {current().person} starts using ToolLoop, you can send them the note. If they confirm it, the tool
                becomes theirs in the app and the loan is recorded with both your signatures, like any other.
              </p>
            </More>
            <Show when={current().sentTo}>
              {(sentTo) => (
                <div class="notice">
                  <strong>Sent to {props.session.person(sentTo()).name} to confirm.</strong>
                  <p>When they offer the tool to you, accept it and this note can be replaced.</p>
                </div>
              )}
            </Show>
            <div class="stack">
              <button type="button" class="primary" onClick={() => setMode({ name: 'link' })}>
                {current().person} uses ToolLoop now
              </button>
              <button type="button" onClick={() => setMode({ name: 'edit' })}>
                Edit note
              </button>
              <Show
                when={confirming()}
                fallback={
                  <button type="button" onClick={() => setConfirming(true)}>
                    I gave it back
                  </button>
                }
              >
                <button
                  type="button"
                  onClick={() => void props.session.removeNote(current().id).then(() => props.onBack())}
                >
                  Remove this note for good
                </button>
              </Show>
            </div>
          </>
        )}
      </Match>
    </Switch>
  );
}
