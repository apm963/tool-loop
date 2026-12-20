import type { ToolId, ToolView } from '@toolloop/core';
import { createSignal, For, Show } from 'solid-js';
import type { OfferReview, Session } from '../session';
import { formatDate, whereabouts } from '../ui/format';
import { Photo } from '../ui/Photo';
import { ToolForm } from './ToolForm';

const LISTING: Record<ToolView['listing'], string | null> = {
  listed: null,
  paused: 'Not lending right now',
  retired: 'Retired',
};

export function ToolCard(props: { session: Session; tool: ToolView; onOpen(): void; caption?: string }) {
  return (
    <li>
      <button type="button" class="tool" onClick={() => props.onOpen()}>
        <Photo session={props.session} id={props.tool.photo} name={props.tool.name} />
        <span class="tool-main">
          <strong>{props.tool.name}</strong>
          <Show when={props.caption ?? (props.tool.category && props.session.categoryLabel(props.tool.category))}>
            {(text) => <span class="category">{text()}</span>}
          </Show>
          <span class="badges">
            <span class="badge" data-status={props.tool.status}>
              {whereabouts(props.session, props.tool)}
            </span>
            <Show when={props.session.overdue(props.tool)}>
              <span class="badge" data-overdue>
                Overdue
              </span>
            </Show>
            <Show when={LISTING[props.tool.listing]}>
              {(label) => (
                <span class="badge" data-listing={props.tool.listing}>
                  {label()}
                </span>
              )}
            </Show>
          </span>
        </span>
      </button>
    </li>
  );
}

export function Tools(props: {
  session: Session;
  onOpen(tool: ToolId): void;
  onReview(offer: OfferReview): void;
  /** Open a private note of something borrowed, or start a new one (null). */
  onNote(note: string | null): void;
}) {
  const [adding, setAdding] = createSignal(false);

  return (
    <Show
      when={!adding()}
      fallback={
        <>
          <h1>Add a tool</h1>
          <ToolForm
            session={props.session}
            submitLabel="Add tool"
            onCancel={() => setAdding(false)}
            onSubmit={async (details) => {
              await props.session.addTool(details);
              setAdding(false);
            }}
          />
        </>
      }
    >
      <Show when={props.session.backupStatus().due && props.session.backupStatus()}>
        {(status) => (
          <div class="notice">
            <Show
              when={status().last}
              fallback={
                <>
                  <strong>You have no backup.</strong>
                  <p>If this device is lost or its browser data cleared, your identity goes with it. Make a backup under “You”.</p>
                </>
              }
            >
              {(last) => (
                <>
                  <strong>Time for a fresh backup.</strong>
                  <p>Things have changed since your last one on {formatDate(last())}. Make a new backup under “You”.</p>
                </>
              )}
            </Show>
          </div>
        )}
      </Show>
      <Show when={props.session.waiting().length > 0}>
        <section class="waiting">
          <h2>Waiting for you</h2>
          <ul class="tools">
            <For each={props.session.waiting()}>
              {(waiting) => (
                <li>
                  <button type="button" class="tool" onClick={() => props.onReview(waiting)}>
                    <span class="tool-main">
                      <strong>{waiting.name}</strong>
                      <span class="category">{waiting.from.name} wants to hand this to you. Tap to review.</span>
                    </span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
      <div class="heading">
        <h1>My tools</h1>
        <button type="button" class="primary" onClick={() => setAdding(true)}>
          Add tool
        </button>
      </div>
      <Show
        when={props.session.tools().length > 0}
        fallback={<p class="empty">Nothing here yet. Add the tools you'd be happy to lend.</p>}
      >
        <ul class="tools">
          <For each={props.session.tools()}>
            {(tool) => <ToolCard session={props.session} tool={tool} onOpen={() => props.onOpen(tool.tool)} />}
          </For>
        </ul>
      </Show>

      <section>
        <div class="heading">
          <h2>Borrowed by me</h2>
          <button type="button" onClick={() => props.onNote(null)}>
            Note a borrowed tool
          </button>
        </div>
        <Show
          when={
            props.session.borrowed().length + props.session.awaitingRecords().length + props.session.borrowedNotes().length > 0
          }
          fallback={<p class="empty">Nothing borrowed. Borrowed from someone who is not on ToolLoop? Note it here.</p>}
        >
          <ul class="tools">
            <For each={props.session.awaitingRecords()}>
              {(item) => (
                <li>
                  <button
                    type="button"
                    class="tool"
                    disabled={!item.tool}
                    onClick={() => item.tool && props.onOpen(item.toolId)}
                  >
                    <span class="tool-main">
                      <strong>{item.name}</strong>
                      <span class="category">From {item.from.name}</span>
                      <span class="badges">
                        <span class="badge">Waiting for records: sync with {item.from.name}</span>
                      </span>
                    </span>
                  </button>
                </li>
              )}
            </For>
            <For each={props.session.borrowed()}>
              {(tool) => (
                <ToolCard
                  session={props.session}
                  tool={tool}
                  caption={`From ${props.session.person(tool.owner).name}`}
                  onOpen={() => props.onOpen(tool.tool)}
                />
              )}
            </For>
            <For each={props.session.borrowedNotes()}>
              {(note) => (
                <li>
                  <button type="button" class="tool" onClick={() => props.onNote(note.id)}>
                    <Photo session={props.session} id={note.details.photo} name={note.details.name} />
                    <span class="tool-main">
                      <strong>{note.details.name}</strong>
                      <span class="category">From {note.person}, not on ToolLoop</span>
                      <span class="badges">
                        <span class="badge">
                          Your note{note.due === undefined ? '' : `, due ${formatDate(note.due)}`}
                        </span>
                        <Show when={props.session.noteOverdue(note)}>
                          <span class="badge" data-overdue>
                            Overdue
                          </span>
                        </Show>
                      </span>
                    </span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
    </Show>
  );
}
