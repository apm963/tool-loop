import type { ToolId } from '@toolloop/core';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { categoryKey } from '../categories';
import type { Session } from '../session';
import { Share } from '../ui/Share';
import { ToolCard } from './Tools';

/** Everyone else's tools: the catalog a circle shares. */
export function Browse(props: { session: Session; onOpen(tool: ToolId): void }) {
  const [filter, setFilter] = createSignal('');

  /** The categories actually present in the catalog, for the filter. */
  const present = createMemo(() => {
    const keys = new Set(props.session.catalog().flatMap((g) => g.tools.flatMap((t) => (t.category ? [categoryKey(t.category)] : []))));
    return props.session.categories().filter((c) => keys.has(c.key));
  });
  const groups = createMemo(() =>
    props.session
      .catalog()
      .map((g) => ({ ...g, tools: g.tools.filter((t) => !filter() || (t.category && categoryKey(t.category) === filter())) }))
      .filter((g) => g.tools.length > 0),
  );

  return (
    <>
      <h1>Browse</h1>
      <Show when={present().length > 0}>
        <label>
          Category
          <select name="categoryFilter" onChange={(e) => setFilter(e.currentTarget.value)}>
            <option value="" selected={filter() === ''}>
              All categories
            </option>
            <For each={present()}>
              {(c) => (
                <option value={c.key} selected={filter() === c.key}>
                  {c.label}
                </option>
              )}
            </For>
          </select>
        </label>
      </Show>
      <Show
        when={props.session.catalog().length > 0}
        fallback={
          <p class="empty">
            {props.session.circles().length === 0
              ? 'Join or create a circle to see what your friends can lend.'
              : 'Nobody in your circles has shared any tools yet. Sync with someone to get the latest.'}
          </p>
        }
      >
        <For each={groups()}>
          {(group) => (
            <section>
              <h2>{group.owner.name}</h2>
              <ul class="tools">
                <For each={group.tools}>
                  {(tool) => <ToolCard session={props.session} tool={tool} onOpen={() => props.onOpen(tool.tool)} />}
                </For>
              </ul>
            </section>
          )}
        </For>
      </Show>
    </>
  );
}

/** Writes a "can I borrow this?" message for a tool's owner. */
/**
 * Writes a request about a tool: to its owner, to borrow it, or (`back`) from
 * someone who lent it, to whoever has it now, to have it returned.
 */
export function BorrowRequest(props: { session: Session; tool: ToolId; back?: boolean; onDone(): void }) {
  const [note, setNote] = createSignal('');
  const [message, setMessage] = createSignal<Uint8Array | null>(null);
  const [error, setError] = createSignal('');
  const [notified, setNotified] = createSignal(false);
  const tool = () => props.session.tool(props.tool);
  /** Who the request goes to. */
  const recipient = () => {
    const view = tool();
    return props.back ? view?.current?.holder : view?.owner;
  };
  const owner = () => {
    const to = recipient();
    return to ? props.session.person(to).name : props.back ? 'whoever has it' : 'the owner';
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    try {
      const to = recipient();
      const request = props.back
        ? props.session.recallMessage(props.tool, note())
        : props.session.requestMessage(props.tool, note());
      setMessage(request);
      // If they take notifications, the request goes straight to their phone as well.
      if (to) void props.session.notify(to, request).then(setNotified);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <h1>{props.back ? `Ask for ${tool()?.name} back` : `Ask to borrow ${tool()?.name}`}</h1>
      <Show
        when={message()}
        fallback={
          <form onSubmit={submit}>
            <label>
              Message to {owner()} <span class="optional">optional</span>
              <textarea name="note" rows={3} maxLength={280} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
            </label>
            <Show when={error()}>
              <p class="error" role="alert">
                {error()}
              </p>
            </Show>
            <div class="actions">
              <button type="button" onClick={() => props.onDone()}>
                Cancel
              </button>
              <button type="submit" class="primary">
                Create request
              </button>
            </div>
          </form>
        }
      >
        {(bytes) => (
          <>
            <Show when={notified()}>
              <p role="status">{owner()} has been sent a notification with your request. You do not need to send it again.</p>
            </Show>
            <Share
              message={bytes()}
              hint={
                props.back
                  ? `Send this to ${owner()}. It is only a request: the record changes when they hand the tool back.`
                  : `Send this to ${owner()}. It is only a request: nothing changes until they hand the tool over.`
              }
              fileName="toolloop-request"
            />
            <div class="actions">
              <button type="button" class="primary" onClick={() => props.onDone()}>
                Done
              </button>
            </div>
          </>
        )}
      </Show>
    </>
  );
}
