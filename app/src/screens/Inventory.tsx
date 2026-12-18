import type { ToolId, ToolView } from '@toolloop/core';
import { createSignal, For, Match, Show, Switch } from 'solid-js';
import type { Session } from '../session';
import { ToolForm } from './ToolForm';

const STATUS: Record<ToolView['status'], string> = {
  home: 'At home',
  onLoan: 'On loan',
  lost: 'Lost',
  forked: 'Disputed',
};

const LISTING: Record<ToolView['listing'], string | null> = {
  listed: null,
  paused: 'Not lending right now',
  retired: 'Retired',
};

export function Inventory(props: { session: Session }) {
  const [editing, setEditing] = createSignal<ToolId | 'new' | null>(null);
  const done = () => setEditing(null);

  return (
    <Switch>
      <Match when={editing() === 'new'}>
        <h1>Add a tool</h1>
        <ToolForm
          submitLabel="Add tool"
          onCancel={done}
          onSubmit={async (details) => {
            await props.session.addTool(details);
            done();
          }}
        />
      </Match>

      <Match when={props.session.tools().find((t) => t.tool === editing())}>
        {(tool) => (
          <>
            <h1>Edit tool</h1>
            <ToolForm
              initial={tool()}
              submitLabel="Save changes"
              onCancel={done}
              onSubmit={async (details) => {
                await props.session.editTool(tool().tool, details);
                done();
              }}
            />
          </>
        )}
      </Match>

      <Match when={true}>
        <div class="heading">
          <h1>My tools</h1>
          <button type="button" class="primary" onClick={() => setEditing('new')}>
            Add tool
          </button>
        </div>
        <Show
          when={props.session.tools().length > 0}
          fallback={<p class="empty">Nothing here yet. Add the tools you'd be happy to lend.</p>}
        >
          <ul class="tools">
            <For each={props.session.tools()}>
              {(tool) => (
                <li class="tool">
                  <div class="tool-main">
                    <h2>{tool.name}</h2>
                    <Show when={tool.category}>
                      <p class="category">{tool.category}</p>
                    </Show>
                    <Show when={tool.notes}>
                      <p class="notes">{tool.notes}</p>
                    </Show>
                    <p class="badges">
                      <span class="badge" data-status={tool.status}>
                        {STATUS[tool.status]}
                      </span>
                      <Show when={LISTING[tool.listing]}>
                        <span class="badge" data-listing={tool.listing}>
                          {LISTING[tool.listing]}
                        </span>
                      </Show>
                    </p>
                  </div>
                  <button type="button" aria-label={`Edit ${tool.name}`} onClick={() => setEditing(tool.tool)}>
                    Edit
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Match>
    </Switch>
  );
}
